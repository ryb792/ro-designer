# -*- coding: utf-8 -*-
"""
稳态水力 + 电路控制仿真内核（v3 方案：Python 自算，无 Modelica）
================================================================
水力模型（方案 2.1 / 2.2）：
  未知量：各节点压力 p + 各流量路径流量 Q
  方程：  每个节点 ΣQ_in − ΣQ_out = 0（流量守恒）
          每条流量路径 Q = f(ΔP)（元件特性，压降形式）
  解法：  平滑方程粗解（least_squares）→ 硬方程 hybrd 精解
  TDS：   收敛后按流路不动点迭代传播，支路按流量加权混合

电路与控制层：
  电气端子网络（union-find 等电位）→ 回路连通性判定（电源→触点链→负载）
  水-电耦合定点迭代：水压→开关触点（带迟滞）→电路→负载通电→水路状态→重解水力
单位：压力 bar（表压）、流量 L/min、电流 A。
"""
import math
from dataclasses import dataclass, field
from collections import deque

import numpy as np
from scipy.optimize import root, least_squares

# ---------- 物性常数（常温常压水，方案 2.0：当常数） ----------
RHO = 1000.0        # kg/m^3
MU = 1.002e-3      # Pa·s（20°C）

PIPE_ID_M = {"2分": 0.0043, "3分": 0.0065}
GPD2LMIN = 3.785 / 1440.0

def osmotic_bar(tds_ppm: float) -> float:
    return 0.00084 * max(tds_ppm, 0.0)

TDS_TEST_REF = 500.0

# 电路受控的水力元件类型
DRIVEN_COMPS = ("pump", "solenoid_inlet", "flush_kit", "flush_valve_2way")
LOAD_DEFAULT_A = {"pump": 1.5, "solenoid_inlet": 0.3, "flush_kit": 0.3, "flush_valve_2way": 0.3}


# ============================================================
# 电路层：等电位并查集 + 回路连通性判定
# ============================================================
class DSU:
    def __init__(self):
        self.parent = {}

    def find(self, x):
        self.parent.setdefault(x, x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra

    def members(self, x):
        r = self.find(x)
        return [k for k in self.parent if self.find(k) == r]


def solve_electric(graph: dict, lib: dict, contacts: dict) -> dict:
    """回路连通性判定。
    contacts: {elem_id: bool} 开关触点闭合状态（True=导通）
    返回负载通电状态 / 触点回显 / 继电器 / 控制器 / 容量统计。
    """
    comp_defs = {c["id"]: c for c in lib["components"]}

    def port_def(nid, pid):
        d = comp_defs.get((graph_nodes.get(nid) or ""))
        if not d:
            return None
        for p in d.get("ports", []):
            if p["id"] == pid:
                return p
        return None

    graph_nodes = {n.get("id"): (n.get("component_id") or n.get("type")) for n in graph.get("nodes", [])}

    # 电气元件（有 elec 端子的）
    elems = {}
    for n in graph.get("nodes", []):
        cid = n.get("component_id") or n.get("type")
        d = comp_defs.get(cid)
        if d and any(p.get("elec") for p in d.get("ports", [])):
            params = {p["key"]: p.get("default") for p in d.get("params", [])}
            params.update(n.get("params") or {})
            elems[n["id"]] = (cid, params)

    def is_elec(nid, pid):
        pd = port_def(nid, pid)
        return bool(pd and pd.get("elec"))

    # 1) 端子并查集：电线边合并
    dsu = DSU()
    for e in graph.get("edges", []):
        a, b = (e.get("from_node"), e.get("from_port") or "out"), (e.get("to_node"), e.get("to_port") or "in")
        if a[0] in elems and b[0] in elems and is_elec(*a) and is_elec(*b):
            dsu.union(a, b)

    # 2) 电源
    sources = [nid for nid, (cid, _) in elems.items() if cid == "power"]

    def src_pair_ok(nid, pp, pm):
        """nid 的 (pp,pm) 端子对是否接到某电源的 (+,−) 对（同一电源）"""
        for sid in sources:
            if dsu.find((nid, pp)) == dsu.find((sid, "e_plus")) and \
               dsu.find((nid, pm)) == dsu.find((sid, "e_minus")):
                return sid
        return None

    # 3) 迭代：继电器线圈 → 触点闭合 → 重合并（3 轮覆盖串级）
    relay_closed = {nid: False for nid, (cid, _) in elems.items() if cid == "relay"}
    for _ in range(3):
        for nid, (cid, params) in elems.items():
            if cid == "relay":
                relay_closed[nid] = src_pair_ok(nid, "c_plus", "c_minus") is not None
        dsu = DSU()
        for e in graph.get("edges", []):
            a, b = (e.get("from_node"), e.get("from_port") or "out"), (e.get("to_node"), e.get("to_port") or "in")
            if a[0] in elems and b[0] in elems and is_elec(*a) and is_elec(*b):
                dsu.union(a, b)
        # 闭合触点：开关（外部状态）+ 继电器（线圈判定）
        for nid, (cid, _) in elems.items():
            if cid in ("high_switch", "low_switch") and contacts.get(nid, True):
                dsu.union((nid, "e1"), (nid, "e2"))
            if cid == "relay" and relay_closed.get(nid):
                dsu.union((nid, "com"), (nid, "no"))

    # 4) 控制器：输入判定 + 输出激活合并
    controller_state = {}
    for nid, (cid, params) in elems.items():
        if cid != "controller":
            continue
        action = params.get("action", "make_water")
        src = src_pair_ok(nid, "dc_plus", "dc_minus")
        st = {"input": src is not None, "action": action, "outputs_on": []}
        if src is not None and action != "standby":
            if action in ("make_water", "flushing"):
                for grp in ("o_pump", "o_inlet"):
                    dsu.union((nid, grp + "_p"), (src, "e_plus"))
                    dsu.union((nid, grp + "_m"), (src, "e_minus"))
                    st["outputs_on"].append(grp)
            if action in ("flushing", "pure_flush"):
                dsu.union((nid, "o_flush_p"), (src, "e_plus"))
                dsu.union((nid, "o_flush_m"), (src, "e_minus"))
                st["outputs_on"].append("o_flush")
        controller_state[nid] = st

    # 5) 负载判定（pump / solenoid_inlet / flush_kit）
    comp_names = {c["id"]: c["name"] for c in lib["components"]}
    loads = []
    load_state = {}   # comp_id -> True / False / None(未接线→手动回退)
    total_a = 0.0
    for nid, (cid, params) in elems.items():
        if cid not in DRIVEN_COMPS:
            continue
        wired = dsu.find((nid, "e_plus")) != dsu.find((nid, "e_plus")) or \
                len(dsu.members((nid, "e_plus"))) > 1 or len(dsu.members((nid, "e_minus"))) > 1
        powered = wired and src_pair_ok(nid, "e_plus", "e_minus") is not None
        cur = float(params.get("current_a", LOAD_DEFAULT_A.get(cid, 0.5)))
        loads.append({"id": nid, "comp_id": cid, "name": comp_names.get(cid, cid),
                      "powered": bool(powered), "wired": bool(wired),
                      "current_a": round(cur if powered else 0.0, 2),
                      "rated_a": round(cur, 2)})
        prev = load_state.get(cid, None)
        if prev is None:
            load_state[cid] = powered if wired else None
        else:
            load_state[cid] = bool(prev or powered)
        total_a += cur if powered else 0.0

    supply_max = None
    for nid, (cid, params) in elems.items():
        if cid == "power":
            supply_max = max(supply_max or 0.0, float(params.get("max_a", 2.0)))

    return {
        "loads": loads,
        "load_state": load_state,
        "relay_closed": relay_closed,
        "controller": controller_state,
        "sources": sources,
        "total_current_a": round(total_a, 2),
        "supply_max_a": supply_max,
    }


# ============================================================
# 水力网络数据结构
# ============================================================
@dataclass
class Junc:
    id: str
    is_boundary: bool = False
    p_fixed: float = 0.0
    members: list = field(default_factory=list)


@dataclass
class Path:
    id: str
    kind: str          # kq2 / orifice / check / pipe / pump / reg_line / ro_perm / ro_channel
    j_from: int
    j_to: int
    params: dict = field(default_factory=dict)


@dataclass
class Elem:
    id: str
    comp_id: str
    name: str
    params: dict
    model: str
    ports: list
    junc_of_port: dict = field(default_factory=dict)


class Network:
    def __init__(self, graph: dict, lib: dict, drive: dict | None = None):
        self.lib = lib
        self.elems: dict = {}
        self.junctions: list = []
        self.jmap: dict = {}
        self.paths: list = []
        self.atm: int = None
        self.regulator_elems: list = []
        self.warnings: list = []
        self._build(graph, drive or {})

    def _junc(self, key: str) -> int:
        if key not in self.jmap:
            self.jmap[key] = len(self.junctions)
            self.junctions.append(Junc(id=key, members=[tuple(key.split(":", 1))]))
        return self.jmap[key]

    def _merge(self, keys: list):
        roots = [self._junc(k) for k in keys]
        target = min(roots)
        for r in roots:
            if r == target or not self.junctions[r].members:
                continue
            j = self.junctions[r]
            for m in j.members:
                self.jmap[f"{m[0]}:{m[1]}"] = target
            self.junctions[target].members.extend(j.members)
            j.members = []

    @staticmethod
    def _pid(node_id: str, port: str) -> str:
        return f"{node_id}:{port}"

    def _build(self, graph: dict, drive: dict):
        comp_defs = {c["id"]: c for c in self.lib["components"]}

        # 1) 元件实例（drive 覆盖电路受控元件的手动参数）
        for n in graph.get("nodes", []):
            cid = n.get("component_id") or n.get("type")
            cdef = comp_defs.get(cid)
            if cdef is None:
                self.warnings.append(f"未知元件类型 {cid}（{n.get('id')}），已跳过")
                continue
            params = {p["key"]: p.get("default") for p in cdef.get("params", [])}
            params.update(n.get("params") or {})
            self.elems[n["id"]] = Elem(
                id=n["id"], comp_id=cid, name=cdef["name"], params=params,
                model=cdef["model"], ports=[p["id"] for p in cdef.get("ports", [])],
            )

        # 1.5) 电路驱动的状态覆盖
        for nid, onoff in (drive.get("pump") or {}).items():
            if nid in self.elems:
                self.elems[nid].params["on"] = bool(onoff)
        for nid, onoff in (drive.get("inlet") or {}).items():
            if nid in self.elems:
                self.elems[nid].params["open"] = bool(onoff)
        for nid, onoff in (drive.get("flush") or {}).items():
            if nid in self.elems:
                if self.elems[nid].model == "kq2":   # 双端口冲洗阀：开/关布尔
                    self.elems[nid].params["open"] = bool(onoff)
                else:                                 # 传统冲洗阀：开度百分比
                    self.elems[nid].params["open_pct"] = 100 if onoff else 0

        # 2) 每个 port 一个连接点（电气端子不建水力连接点）
        for eid, e in self.elems.items():
            if e.model == "electrical":
                continue
            cdef = comp_defs[e.comp_id]
            for pd in cdef.get("ports", []):
                if pd.get("elec"):
                    continue
                e.junc_of_port[pd["id"]] = self._junc(self._pid(eid, pd["id"]))

        # 3) 画布水路线合并（电气端子的连线不进水力网络）
        for edge in graph.get("edges", []):
            a, b = (edge.get("from_node"), edge.get("from_port") or "out"), \
                   (edge.get("to_node"), edge.get("to_port") or "in")
            pa, pb = comp_defs.get(self.elems[a[0]].comp_id) if a[0] in self.elems else None, \
                     comp_defs.get(self.elems[b[0]].comp_id) if b[0] in self.elems else None
            a_elec = any(p["id"] == a[1] and p.get("elec") for p in (pa or {}).get("ports", []))
            b_elec = any(p["id"] == b[1] and p.get("elec") for p in (pb or {}).get("ports", []))
            if a_elec or b_elec:
                continue  # 电线：不属于水力网络
            if self._pid(*a) in self.jmap and self._pid(*b) in self.jmap:
                self._merge([self._pid(*a), self._pid(*b)])
            else:
                self.warnings.append(f"水路连线端点悬空：{a[0]}:{a[1]} ↔ {b[0]}:{b[1]}，忽略该线")

        # 4) merge 模型元件：自身所有水路 port 同压合并
        for eid, e in self.elems.items():
            if e.model == "merge":
                self._merge([self._pid(eid, p) for p in e.junc_of_port.keys()])

        # 4.5) 统一重映射：合并后 junc_of_port 指向代表元 junction
        for eid, e in self.elems.items():
            for port in list(e.junc_of_port.keys()):
                e.junc_of_port[port] = self.jmap[self._pid(eid, port)]

        # 5) 大气节点
        self.atm = len(self.junctions)
        self.junctions.append(Junc(id="_atmosphere", is_boundary=True, p_fixed=0.0))

        # 6) 边界
        for eid, e in self.elems.items():
            if e.model == "source_p":
                j = e.junc_of_port.get("out")
                if j is not None:
                    self.junctions[j].is_boundary = True
                    self.junctions[j].p_fixed = float(e.params.get("p_in", 2.5))
            elif e.model == "tank":
                j = e.junc_of_port.get("in")
                if j is None:
                    continue
                if e.params.get("mode", "charging") == "charging":
                    self.junctions[j].is_boundary = True
                    self.junctions[j].p_fixed = float(e.params.get("p_now", 2.2))

        # 7) 流量路径
        for eid, e in self.elems.items():
            p = e.params
            jp = e.junc_of_port
            if e.model in ("source_p", "electrical", "tank", "merge"):
                continue
            if e.model == "kq2":
                if "open" in p and not p["open"]:
                    continue  # 阀关死
                k = (float(p.get("dp_rated", 0.1)) / max(float(p.get("q_rated", 1.0)), 1e-6) ** 2)
                k *= (1.0 + 9.0 * float(p.get("clog", 0) or 0.0))
                self.paths.append(Path(f"{eid}:main", "kq2", jp["in"], jp["out"], {"k": k}))
            elif e.model == "orifice":
                c = float(p.get("q_rated", 1.0)) / math.sqrt(max(float(p.get("dp_rated", 1.0)), 1e-6))
                c *= (float(p.get("open_pct", 100)) / 100.0)
                if c <= 1e-9:
                    continue
                j0 = list(jp.values())[0]
                self.paths.append(Path(f"{eid}:atm", "orifice", j0, self.atm, {"c": c}))
            elif e.model == "check":
                c = float(p.get("q_rated", 1.0)) / math.sqrt(max(float(p.get("dp_rated", 0.1)), 1e-6))
                self.paths.append(Path(f"{eid}:chk", "check", jp["in"], jp["out"],
                                       {"c": c, "crack": float(p.get("crack_p", 0.05))}))
            elif e.model == "pipe":
                d = PIPE_ID_M.get(p.get("size", "2分"), 0.0043)
                self.paths.append(Path(f"{eid}:pipe", "pipe", jp["in"], jp["out"],
                                       {"d": d, "L": float(p.get("length_m", 0.5))}))
            elif e.model == "pump":
                if not p.get("on", True):
                    continue  # 泵断电：阻断
                qw = max(float(p.get("q_work", 0.5)), 1e-3)
                pw = float(p.get("p_work", 5.5))
                h0 = float(p.get("h0", 8.0))
                k = max((h0 - pw) / qw ** 2, 1e-6)
                self.paths.append(Path(f"{eid}:pump", "pump", jp["in"], jp["out"],
                                       {"h0": h0, "k": k}))
            elif e.model == "regulator":
                self.paths.append(Path(f"{eid}:reg", "reg_line", jp["in"], jp["out"],
                                       {"k": float(p.get("k_local", 0.02))}))
                self.regulator_elems.append(eid)
            elif e.model == "ro_mem":
                gpd = float(p.get("gpd", 75))
                p_test = float(p.get("p_test", 4.14))
                q_rated_lmin = gpd * GPD2LMIN
                a_coef = q_rated_lmin / max(p_test - osmotic_bar(TDS_TEST_REF), 0.5)
                self.paths.append(Path(f"{eid}:perm", "ro_perm", jp["in"], jp["perm"],
                                       {"a": a_coef, "rej": float(p.get("rejection", 97)) / 100.0}))
                self.paths.append(Path(f"{eid}:chan", "ro_channel", jp["in"], jp["conc"],
                                       {"kd": float(p.get("membrane_dp", 0.1))}))
            else:
                self.warnings.append(f"元件 {eid}（{e.name}）模型 {e.model} 未实现，忽略")


# ============================================================
# 特性方程（压降形式：ΔP_model(Q)）
# ============================================================
def churchill_f(re: float) -> float:
    re = max(re, 1e-8)
    eps_over_d = 3.5e-4
    a = (2.457 * math.log(1.0 / ((7.0 / re) ** 0.9 + 0.27 * eps_over_d))) ** 16
    b = (37530.0 / re) ** 16
    return 8.0 / re if re < 1e-6 else ((8.0 / re) ** 12 + 1.0 / (a + b) ** 1.5) ** (1.0 / 12.0)


def dp_pipe_of_q(q_abs_lmin: float, d: float, L: float) -> float:
    a = math.pi * d * d / 4.0
    v = (q_abs_lmin / 60000.0) / a
    if v <= 0:
        return 0.0
    re = RHO * v * d / MU
    f = churchill_f(re)
    return f * (L / d) * RHO * v * v / 2.0 / 1e5


# ============================================================
# 单次水力求解（给定驱动状态）
# ============================================================
def _solve_hydraulic(graph: dict, lib: dict, drive: dict | None,
                     tds_in_default: float = 300.0):
    """返回 (result, internals)。internals=None 表示求解失败。"""
    net = Network(graph, lib, drive)
    warn = list(net.warnings)

    used = set()
    for pa in net.paths:
        used.add(pa.j_from)
        used.add(pa.j_to)
    live = sorted(i for i in range(len(net.junctions))
                  if i != net.atm and (i in used or net.junctions[i].is_boundary))
    live = [i for i in live if i in used]

    if not any(net.junctions[i].is_boundary for i in live):
        return _err("网络中没有进水源或水路完全断开（请添加「进水三通球阀」并用连线接入水路）", warn), None

    # 无流动工况：静压传播（无压降），仍产出完整结果与压力场
    if not net.paths:
        p_src = next((net.junctions[i].p_fixed for i in live if net.junctions[i].is_boundary), 0.0)
        p = np.array([j.p_fixed if j.is_boundary else p_src for j in net.junctions])
        q_vals = np.zeros(0)
        tds_map = _propagate_tds(net, p, q_vals, live)
        summary = _summary(net, p, q_vals, tds_map)
        res = {"ok": True,
               "warnings": warn + ["当前工况无流动（如泵断电/龙头关闭且压力桶断开）：全网静压，流量=0"],
               "checks": _checks(net, p, summary), "nodes": _nodes_out(net, live, p, tds_map),
               "elements": [], "summary": summary, "residual_max": 0.0}
        return res, {"net": net, "p": p, "live": live, "q_vals": q_vals, "frozen_j": set()}

    # ---- 死水区 + 关死止逆阀的迭代处理 ----
    # 1) 无真源连通分量 = 死水区（泵断电后的膜腔等），剔除；
    # 2) 止逆阀"反向关死"是解相关的（桶压顶住才关）：解出后检测到反向关死
    #    → 删路径 → 重新分量分析 → 重解，直到稳定。
    frozen_j = set()
    src_tds = tds_in_default
    for eid, e in net.elems.items():
        if e.comp_id == "inlet":
            src_tds = float(e.params.get("tds_in", tds_in_default))

    def smooth_plus(v: float, eps: float) -> float:
        return 0.5 * (v + math.sqrt(v * v + eps * eps))

    def dp_model(pa: Path, q: float, eps: float) -> float:
        pr, k = pa.params, pa.kind
        qp = smooth_plus(q, eps)
        if k in ("kq2", "reg_line"):
            return pr["k"] * q * abs(q)
        if k == "orifice":
            return (qp / pr["c"]) ** 2
        if k == "check":
            return pr["crack"] + (qp / pr["c"]) ** 2
        if k == "pump":
            return -(pr["h0"] - pr["k"] * qp * qp)
        if k == "ro_perm":
            return osmotic_bar(src_tds) + q / pr["a"]
        if k == "ro_channel":
            return pr["kd"] * q
        if k == "pipe":
            s = 1.0 if q >= 0 else -1.0
            return s * dp_pipe_of_q(abs(q), pr["d"], pr["L"])
        raise ValueError(k)

    def analyze_components():
        """返回 (frozen_j, frozen_paths)：无真源连通分量及其路径"""
        adj = {}
        for qi, pa in enumerate(net.paths):
            adj.setdefault(pa.j_from, []).append(pa.j_to)
            adj.setdefault(pa.j_to, []).append(pa.j_from)

        def is_true_source(ji):
            j = net.junctions[ji]
            return j.is_boundary and j.p_fixed > 1e-9

        comp_of, comp_has_b = {}, {}
        ncomp = 0
        for ji in live:
            if ji in comp_of:
                continue
            stack = [ji]
            comp_of[ji] = ncomp
            has_b = is_true_source(ji)
            while stack:
                u = stack.pop()
                for v in adj.get(u, []):
                    if v not in comp_of:
                        comp_of[v] = ncomp
                        has_b = has_b or is_true_source(v)
                        stack.append(v)
            comp_has_b[ncomp] = has_b
            ncomp += 1
        fj = {ji for ji in live if not comp_has_b[comp_of[ji]]}
        fp = {qi for qi, pa in enumerate(net.paths)
              if pa.j_from in fj or pa.j_to in fj}
        return fj, fp

    def solve_core():
        """对当前 net.paths 求解，返回 (p, q_vals, err, hard_res)"""
        live_active = [ji for ji in live if ji not in frozen_j]
        jidx = {ji: n for n, ji in enumerate(live_active)}
        n_p, n_q = len(live_active), len(net.paths)
        x0 = np.zeros(n_p + n_q)
        hops = _bfs_hops(net, live_active)
        src_j = [i for i in live_active if net.junctions[i].is_boundary]
        p_src = net.junctions[src_j[0]].p_fixed if src_j else 2.5
        for ji in live_active:
            n = jidx[ji]
            x0[n] = net.junctions[ji].p_fixed if net.junctions[ji].is_boundary \
                else max(p_src * (1.0 - 0.10 * hops.get(ji, 6)), 0.05)
        for qi, pa in enumerate(net.paths):
            if pa.kind == "pump":
                x0[n_p + qi] = 0.5
            elif pa.kind in ("orifice", "ro_perm", "ro_channel"):
                x0[n_p + qi] = 0.2
            else:
                x0[n_p + qi] = 0.1

        def residual(x: np.ndarray, eps: float = 0.0) -> np.ndarray:
            p = np.empty(len(net.junctions))
            for ji, n in jidx.items():
                p[ji] = x[n]
            p[net.atm] = 0.0
            for ji in live_active:
                if net.junctions[ji].is_boundary:
                    p[ji] = net.junctions[ji].p_fixed
            r = np.zeros(n_p + n_q)
            accum = np.zeros(len(net.junctions))
            for qi, pa in enumerate(net.paths):
                q = x[n_p + qi]
                accum[pa.j_from] -= q
                accum[pa.j_to] += q
            for n, ji in enumerate(live_active):
                if not net.junctions[ji].is_boundary:
                    r[n] = accum[ji]
            for qi, pa in enumerate(net.paths):
                dp_actual = p[pa.j_from] - p[pa.j_to]
                r[n_p + qi] = dp_model(pa, float(x[n_p + qi]), eps) - dp_actual
            return r

        sol = least_squares(lambda xx: residual(xx, eps=5e-2), x0, method="trf",
                            xtol=1e-12, ftol=1e-12, gtol=1e-12, max_nfev=20000)
        x = sol.x
        hard_res = float(np.max(np.abs(residual(x, eps=0.0))))
        if hard_res > 1e-6:
            sol2 = root(lambda xx: residual(xx, eps=0.0), x, method="hybr",
                        options={"maxfev": 20000, "xtol": 1e-12})
            x = sol2.x
            hard_res = float(np.max(np.abs(residual(x, eps=0.0))))
            if hard_res > 1e-6:
                sol3 = least_squares(lambda xx: residual(xx, eps=0.0), x, method="trf",
                                     xtol=1e-13, ftol=1e-13, gtol=1e-13, max_nfev=40000)
                x = sol3.x
                hard_res = float(np.max(np.abs(residual(x, eps=0.0))))
                if hard_res > 1e-4:
                    return None, None, f"求解未收敛（残差 {hard_res:.2e}）。常见原因：水路有断点、缺少出口（龙头/废水阀/压力桶都没开）、所有阀都关死", None
                warn.append("经 least_squares 兜底收敛")
        p = np.empty(len(net.junctions))
        for ji, n in jidx.items():
            p[ji] = x[n]
        p[net.atm] = 0.0
        return p, x[n_p:], None, hard_res

    last_hard_res = 0.0
    for _attempt in range(4):
        frozen_j, frozen_paths = analyze_components()
        if frozen_paths:
            warn.append(f"检测到无源死水区（泵断电/阀门隔离后的封闭水段）：{len(frozen_paths)} 条路径无流动，"
                        "该区段压力不确定（N/A）。这是稳态仿真的固有局限，动态过程属二期")
            net.paths = [pa for qi, pa in enumerate(net.paths) if qi not in frozen_paths]
            continue
        p, q_vals, err, last_hard_res = solve_core()
        if err:
            return _err(err, warn), None
        # 检测应关死的止逆阀：显著倒流（负流量=模型松弛假象）或压差低于开启压力
        newly_closed = []
        for qi, pa in enumerate(net.paths):
            if pa.kind != "check":
                continue
            dp = p[pa.j_from] - p[pa.j_to]
            if q_vals[qi] < -1e-6 or (abs(q_vals[qi]) <= 1e-6 and dp < pa.params["crack"] - 1e-9):
                newly_closed.append(qi)
        if newly_closed:
            closed_names = "、".join(
                (net.elems.get(net.paths[qi].id.split(":")[0]).name or net.paths[qi].id)
                for qi in newly_closed if net.paths[qi].id.split(":")[0] in net.elems)
            warn.append(f"止逆阀被下游压力顶住关死（不导通）：{closed_names}")
            net.paths = [pa for qi, pa in enumerate(net.paths) if qi not in set(newly_closed)]
            continue
        break

    live_active = [ji for ji in live if ji not in frozen_j]

    tds_map = _propagate_tds(net, p, q_vals, live_active)
    elems_out = _elements_out(net, p, q_vals)
    summary = _summary(net, p, q_vals, tds_map)
    checks = _checks(net, p, summary)

    res = {"ok": True, "warnings": warn, "checks": checks,
           "nodes": _nodes_out(net, live_active, p, tds_map, frozen=frozen_j),
           "elements": elems_out, "summary": summary,
           "residual_max": last_hard_res}
    return res, {"net": net, "p": p, "live": live_active, "q_vals": q_vals,
                 "frozen_j": frozen_j}


# ============================================================
# 顶层：水-电耦合控制迭代
# ============================================================
def solve(graph: dict, lib: dict, tds_in_default: float = 300.0) -> dict:
    comp_defs = {c["id"]: c for c in lib["components"]}
    node_comp = {n.get("id"): (n.get("component_id") or n.get("type"))
                 for n in graph.get("nodes", [])}

    def is_elec_port(nid, port):
        d = comp_defs.get(node_comp.get(nid))
        return bool(d) and any(p["id"] == (port or "") and p.get("elec") for p in d.get("ports", []))

    has_elec_wires = any(
        is_elec_port(e.get("from_node"), e.get("from_port")) and
        is_elec_port(e.get("to_node"), e.get("to_port"))
        for e in graph.get("edges", []))
    has_power = any(node_comp.get(n.get("id")) == "power" for n in graph.get("nodes", []))

    # ---------- 无电路：手动模式（原有流程） ----------
    if not (has_elec_wires and has_power):
        res, internals = _solve_hydraulic(graph, lib, None, tds_in_default)
        res["control"] = _build_control_result(
            mode="manual", elec=None, net=internals["net"] if internals else None,
            p=internals["p"] if internals else None, graph=graph, lib=lib)
        return res

    # ---------- 水-电耦合定点迭代 ----------
    hp_closed, lp_closed = {}, {}
    pump_e, inlet_e, flush_e = {}, {}, {}   # elem_id -> bool（电路驱动）
    last_sig = None
    res, internals, elec = None, None, None
    oscillating = True

    for _it in range(12):
        drive = {}
        if pump_e:
            drive["pump"] = pump_e
        if inlet_e:
            drive["inlet"] = inlet_e
        if flush_e:
            drive["flush"] = flush_e
        res, internals = _solve_hydraulic(graph, lib, drive or None, tds_in_default)
        if internals is None:
            # 水力求解失败：控制层无法继续，直接返回失败
            res["control"] = {"mode": "circuit", "loads": [], "switches": [], "actions": []}
            return res

        # 触点迟滞判定（带记忆）；开关水路在死水区或已从活动集合消失
        # （如泵断电后高压开关腔被逆止阀锁死、龙头关死成死端）时，保持上一轮记忆
        frozen_j = internals.get("frozen_j", set())
        live_set = set(internals.get("live", []))
        for eid, e in internals["net"].elems.items():
            j = e.junc_of_port.get("in")
            if j is None or j in frozen_j or j not in live_set:
                continue
            p_val = float(internals["p"][j])
            if e.comp_id == "high_switch":
                p_off = float(e.params.get("p_off", 2.5))
                p_on = float(e.params.get("p_on", 2.0))
                if eid not in hp_closed:
                    # 初始记忆：显式工况参数（停机冲洗=断开）优先；带内默认制水中
                    cn = e.params.get("contact_now", "closed")
                    hp_closed[eid] = (cn != "open")
                prev = hp_closed[eid]
                if p_val >= p_off:
                    hp_closed[eid] = False
                elif p_val <= p_on:
                    hp_closed[eid] = True
                else:
                    hp_closed[eid] = prev
            elif e.comp_id == "low_switch":
                p_off = float(e.params.get("p_off", 0.5))
                p_on = float(e.params.get("p_on", 0.8))
                if eid not in lp_closed:
                    cn = e.params.get("contact_now", "closed")
                    lp_closed[eid] = (cn != "open")
                prev = lp_closed[eid]
                if p_val <= p_off:
                    lp_closed[eid] = False
                elif p_val >= p_on:
                    lp_closed[eid] = True
                else:
                    lp_closed[eid] = prev

        contacts = {}
        contacts.update({eid: v for eid, v in hp_closed.items()})
        contacts.update({eid: v for eid, v in lp_closed.items()})
        elec = solve_electric(graph, lib, contacts)

        # 负载通电状态反馈到水路（未接线的负载保持手动参数 → 不进 drive）
        pump_e = {ld["id"]: ld["powered"] for ld in elec["loads"]
                  if ld["comp_id"] == "pump" and ld["wired"]}
        inlet_e = {ld["id"]: ld["powered"] for ld in elec["loads"]
                   if ld["comp_id"] == "solenoid_inlet" and ld["wired"]}
        flush_e = {ld["id"]: ld["powered"] for ld in elec["loads"]
                   if ld["comp_id"] in ("flush_kit", "flush_valve_2way") and ld["wired"]}

        sig = (repr(sorted(pump_e.items())), repr(sorted(inlet_e.items())),
               repr(sorted(flush_e.items())), repr(sorted(hp_closed.items())),
               repr(sorted(lp_closed.items())))
        if sig == last_sig:
            oscillating = False
            break
        last_sig = sig

    if oscillating:
        res["warnings"] = list(res.get("warnings", [])) + [
            "控制状态 12 轮未稳定（振荡）。常见原因：开关没有迟滞差（断开值=恢复值）、或开关装在泵出口等压力随泵启停剧烈波动的位置"]

    res["control"] = _build_control_result(
        mode="circuit", elec=elec, net=internals["net"], p=internals["p"],
        graph=graph, lib=lib,
        hp=hp_closed, lp=lp_closed, oscillating=oscillating,
        internals=internals)
    return res


def _build_control_result(mode, elec, net, p, graph, lib, hp=None, lp=None,
                          oscillating=False, internals=None):
    """组装 control 结果段（含动作解释与容量检查）"""
    comp_names = {c["id"]: c["name"] for c in lib["components"]}
    out = {"mode": mode, "loads": [], "switches": [], "actions": [], "warnings": []}
    if mode == "manual":
        out["actions"] = ["未接入电路（没有电线或没有电源元件）：泵/电磁阀按各自手动参数运行"]
        for eid, e in (net.elems if net else {}).items():
            if e.comp_id == "pump":
                out["loads"].append({"id": eid, "name": e.name, "comp_id": e.comp_id,
                                     "powered": bool(e.params.get("on", True)),
                                     "source": "手动", "current_a": float(e.params.get("current_a", 1.5)) if e.params.get("on") else 0.0})
        return out

    out["loads"] = [
        {"id": ld["id"], "name": ld["name"], "comp_id": ld["comp_id"],
         "powered": ld["powered"],
         "source": "电路" if ld["wired"] else "手动（未接线）",
         "current_a": ld["current_a"]}
        for ld in elec["loads"]]
    out["load_state"] = elec["load_state"]
    if elec["sources"] and elec["supply_max_a"] is not None:
        out["capacity"] = {"total_a": elec["total_current_a"],
                           "max_a": elec["supply_max_a"],
                           "ok": elec["total_current_a"] <= elec["supply_max_a"]}
        if not out["capacity"]["ok"]:
            out["warnings"].append(
                f"电源容量不足：负载合计 {elec['total_current_a']} A > 电源最大 {elec['supply_max_a']} A，实际会欠压/过载")

    # 开关触点状态表
    if internals:
        frozen_j = internals.get("frozen_j", set())
        for eid, e in internals["net"].elems.items():
            if e.comp_id in ("high_switch", "low_switch"):
                j = e.junc_of_port.get("in")
                closed = (hp or {}).get(eid, True) if e.comp_id == "high_switch" else (lp or {}).get(eid, True)
                p_off = float(e.params.get("p_off", 2.5 if e.comp_id == "high_switch" else 0.5))
                p_on = float(e.params.get("p_on", 2.0 if e.comp_id == "high_switch" else 0.8))
                pv = None if (j is None or j in frozen_j) else round(float(internals["p"][j]), 3)
                out["switches"].append({
                    "id": eid, "name": e.name, "contact": bool(closed),
                    "pressure_bar": pv, "p_off": p_off, "p_on": p_on,
                    "state_text": "触点闭合" if closed else "触点断开"})

    # 动作解释
    pump_load = next((ld for ld in out["loads"] if ld["comp_id"] == "pump"), None)
    if pump_load and pump_load["powered"]:
        out["actions"].append("泵通电运转 → 制水中")
    elif pump_load:
        hp_open = any(not sw["contact"] and "高压" in sw["name"] for sw in out["switches"])
        lp_open = any(not sw["contact"] and "低压" in sw["name"] for sw in out["switches"])
        if lp_open:
            out["actions"].append("缺水保护：低压开关断开（进水压力低于断开值），泵断电；压力回升后自恢复")
        elif hp_open:
            out["actions"].append("满桶待机：高压开关断开（压力达到断开值），泵断电；龙头放水使压力回落到恢复值以下后自启")
        else:
            out["actions"].append("泵断电：泵供电回路不导通（检查电脑板动作模式/继电器触点/接线）")
    for rid, on in (elec["relay_closed"] if elec else {}).items():
        out["actions"].append(f"继电器 {rid}：线圈{'通电→触点闭合' if on else '断电→触点断开'}")
    for cid, st in (elec["controller"] if elec else {}).items():
        act = {"make_water": "制水", "flushing": "冲洗", "standby": "待机"}.get(st["action"], st["action"])
        if not st["input"]:
            out["actions"].append(f"电脑板 {cid}：DC 输入未接电源——输出全部无效")
        else:
            out["actions"].append(f"电脑板 {cid}：{act}模式（供电输出：{len(st['outputs_on'])} 路）")
    if oscillating:
        out["actions"].append("⚠ 控制状态振荡，见 warnings")
    out["relay_closed"] = elec["relay_closed"] if elec else {}
    out["controller"] = elec["controller"] if elec else {}
    return out


# ============================================================
# 辅助输出
# ============================================================
def _err(msg: str, warn: list) -> dict:
    return {"ok": False, "error": msg, "warnings": warn, "checks": [],
            "elements": [], "nodes": [], "summary": {}}


def _bfs_hops(net: Network, live: list) -> dict:
    adj = {}
    for pa in net.paths:
        adj.setdefault(pa.j_from, []).append(pa.j_to)
        adj.setdefault(pa.j_to, []).append(pa.j_from)
    src = [i for i in live if net.junctions[i].is_boundary]
    hops = {i: 0 for i in src}
    dq = deque(src)
    while dq:
        u = dq.popleft()
        for v in adj.get(u, []):
            if v not in hops:
                hops[v] = hops[u] + 1
                dq.append(v)
    return hops


def _propagate_tds(net: Network, p, q_vals, live) -> dict:
    """TDS 不动点迭代：
    - 支路按流量加权混合
    - 双向传播：倒灌（Q<0）时水从 to 侧带 TDS 回 from 侧（原样携带，不脱除）
    - 无任何流入信息的节点 TDS = None（前端显示 N/A），不再回退进水初值
    - RO 浓水按质量守恒浓缩（正向产水时）
    """
    removal_of_path = {}
    for qi, pa in enumerate(net.paths):
        eid = pa.id.split(":")[0]
        e = net.elems.get(eid)
        if e and e.comp_id == "ro_mem":
            removal_of_path[qi] = float(e.params.get("rejection", 97)) / 100.0
        elif e:
            cdef = next((c for c in net.lib["components"] if c["id"] == e.comp_id), None)
            removal_of_path[qi] = float(cdef.get("tds_removal", 0.0)) if cdef else 0.0

    fixed_src = {}
    for eid, e in net.elems.items():
        if e.comp_id == "inlet":
            j = e.junc_of_port.get("out")
            if j is not None:
                fixed_src[j] = float(e.params.get("tds_in", 300.0))
        elif e.comp_id == "tank" and e.params.get("mode", "charging") == "charging":
            # 桶内是存储水体：放水时流出水的 TDS = 桶内水 TDS（不靠流入传播）
            j = e.junc_of_port.get("in")
            if j is not None:
                fixed_src.setdefault(j, float(e.params.get("tds_tank", 12.0)))

    est = {ji: fixed_src.get(ji) for ji in live}   # None = 未知（不回退 300）
    for _ in range(300):
        aq, aqt = {}, {}
        for qi, pa in enumerate(net.paths):
            q = q_vals[qi]
            if abs(q) <= 1e-12:
                continue
            # 传播方向：正流量 from→to；倒灌（负流量）to→from
            src_j, dst_j = (pa.j_from, pa.j_to) if q > 0 else (pa.j_to, pa.j_from)
            t_src = est.get(src_j)
            if t_src is None:
                continue
            eid = pa.id.split(":")[0]
            e = net.elems.get(eid)
            rej = removal_of_path.get(qi, 0.0)
            if e and e.comp_id == "ro_mem" and pa.kind == "ro_perm":
                t_out = t_src * (1.0 - rej) if q > 0 else t_src   # 正向脱盐；倒灌纯水原样
            elif e and e.comp_id == "ro_mem" and pa.kind == "ro_channel" and q > 0:
                # 浓水：质量守恒浓缩 (Q_in·T_in − Q_perm·T_perm)/Q_conc
                qp, tp = 0.0, t_src * (1.0 - rej)
                for qj, pb in enumerate(net.paths):
                    if pb.id.split(":")[0] == eid and pb.kind == "ro_perm":
                        qp = q_vals[qj]
                qc = max(q, 1e-9)
                q_in_mem = qp + qc
                t_out = max((q_in_mem * t_src - qp * tp) / qc, 0.0)
            else:
                t_out = t_src * (1.0 - rej)
            aq[dst_j] = aq.get(dst_j, 0.0) + abs(q)
            aqt[dst_j] = aqt.get(dst_j, 0.0) + abs(q) * t_out
        new_est = {}
        for ji in live:
            if ji in fixed_src:
                new_est[ji] = fixed_src[ji]
            elif aq.get(ji, 0.0) > 1e-12:
                new_est[ji] = aqt[ji] / aq[ji]
            else:
                new_est[ji] = est.get(ji)   # 保持未知，不编造数值
        diff = 0.0
        for ji in live:
            a, b = est.get(ji), new_est.get(ji)
            if a is None and b is None:
                continue
            diff = max(diff, abs((a or 0.0) - (b or 0.0)))
        est = new_est
        if diff < 1e-10:
            break
    return est


def _nodes_out(net: Network, live: list, p, tds_map, frozen=None) -> list:
    frozen = frozen or set()
    out = []
    for ji in live:
        j = net.junctions[ji]
        parts = []
        for (nid, port) in j.members[:4]:
            el = net.elems.get(nid)
            if el:
                parts.append(f"{el.name}·{port}")
        is_frozen = ji in frozen
        tds_v = tds_map.get(ji)
        out.append({
            "junction": j.id,
            "label": " / ".join(parts) if parts else j.id,
            "members": [f"{n}:{pt}" for (n, pt) in j.members],
            "pressure_bar": None if is_frozen else round(float(p[ji]), 4),
            "tds_ppm": None if (is_frozen or tds_v is None) else round(float(tds_v), 1),
            "is_boundary": j.is_boundary,
        })
    return out


def _elements_out(net: Network, p, q_vals) -> list:
    out = []
    for qi, pa in enumerate(net.paths):
        eid = pa.id.split(":")[0]
        e = net.elems.get(eid)
        if not e:
            continue
        item = {
            "id": eid, "name": e.name, "comp_id": e.comp_id,
            "path": pa.kind,
            "q_lmin": round(float(q_vals[qi]), 4),
            "dp_bar": round(float(p[pa.j_from] - p[pa.j_to]), 4),
        }
        if e.comp_id == "ro_mem":
            item["role"] = "产水" if pa.kind == "ro_perm" else "浓水"
        out.append(item)
    return out


def _summary(net: Network, p, q_vals, tds_map) -> dict:
    perm_q = conc_q = faucet_q = 0.0
    perm_tds = conc_tds = None
    pump_dp = pump_q = None
    mem_in_p = None
    pump_on = False
    for qi, pa in enumerate(net.paths):
        eid = pa.id.split(":")[0]
        e = net.elems.get(eid)
        if e and e.comp_id == "ro_mem":
            if pa.kind == "ro_perm":
                perm_q += q_vals[qi]
                perm_tds = tds_map.get(pa.j_to)
            elif pa.kind == "ro_channel":
                conc_q += q_vals[qi]
                conc_tds = tds_map.get(pa.j_to)
            if pa.kind in ("ro_perm", "ro_channel"):
                mem_in_p = float(p[pa.j_from])
        elif e and e.comp_id == "faucet":
            faucet_q += q_vals[qi]
        if pa.kind == "pump":
            pump_dp = float(p[pa.j_from] - p[pa.j_to])
            pump_q = float(q_vals[qi])
            pump_on = True
    denom = perm_q + conc_q
    recovery = (perm_q / denom * 100.0) if denom > 1e-9 else 0.0
    waste_ratio = (conc_q / perm_q) if perm_q > 1e-9 else None
    return {
        "perm_flow_lmin": round(perm_q, 4),
        "conc_flow_lmin": round(conc_q, 4),
        "faucet_flow_lmin": round(faucet_q, 4),
        "recovery_pct": round(recovery, 1),
        "waste_ratio": round(waste_ratio, 2) if waste_ratio else None,
        "perm_tds_ppm": round(float(perm_tds), 1) if perm_tds is not None else None,
        "conc_tds_ppm": round(float(conc_tds), 1) if conc_tds is not None else None,
        "pump_dp_bar": round(pump_dp, 3) if pump_dp is not None else None,
        "pump_q_lmin": round(pump_q, 4) if pump_q is not None else None,
        "pump_running": pump_on,
        "mem_in_p_bar": round(mem_in_p, 3) if mem_in_p is not None else None,
        "_conc_q_raw": conc_q,
    }


def _checks(net: Network, p, summary) -> list:
    checks = []
    for eid, e in net.elems.items():
        if e.comp_id == "high_switch":
            j = e.junc_of_port.get("in")
            if j is not None:
                pv = float(p[j])
                thr = float(e.params.get("p_off", 2.5))
                trig = pv >= thr
                checks.append({"element": eid, "name": "高压开关",
                               "detail": f"位置压力 {pv:.2f} bar / 断开值 {thr} bar",
                               "state": "达到断开值（触点应断开，泵停止制水）" if trig else "未达到断开值（触点闭合）",
                               "triggered": bool(trig)})
        elif e.comp_id == "low_switch":
            j = e.junc_of_port.get("in")
            if j is not None:
                pv = float(p[j])
                thr = float(e.params.get("p_off", 0.5))
                trig = pv <= thr
                checks.append({"element": eid, "name": "低压开关",
                               "detail": f"位置压力 {pv:.2f} bar / 断开值 {thr} bar",
                               "state": "低于断开值（缺水保护，泵断电）" if trig else "正常（进水充足）",
                               "triggered": bool(trig)})
    mem_p = summary.get("mem_in_p_bar")
    if mem_p is not None:
        if mem_p < 3.0:
            checks.append({"element": "-", "name": "膜进水压力",
                           "detail": f"{mem_p:.2f} bar（75G 标定工况 4.14 bar）",
                           "state": "偏低：产水量会明显低于额定，检查泵供电/前置滤芯堵塞", "triggered": True})
        elif mem_p > 8.5:
            checks.append({"element": "-", "name": "膜进水压力",
                           "detail": f"{mem_p:.2f} bar",
                           "state": "偏高：超出家用膜常见范围（<8.5 bar），检查泵参数", "triggered": True})
    rec = summary.get("recovery_pct") or 0.0
    if (summary.get("perm_flow_lmin") or 0) > 1e-6 and (summary.get("_conc_q_raw") or 0) > 1e-6:
        if rec > 45:
            checks.append({"element": "-", "name": "回收率", "detail": f"{rec:.1f}%",
                           "state": "偏高：浓水比过小，膜易结垢（家用常见 33%~50%）", "triggered": True})
        elif rec < 12:
            checks.append({"element": "-", "name": "回收率", "detail": f"{rec:.1f}%",
                           "state": "偏低：废水浪费，可调小废水比阀开度", "triggered": True})
    return checks
