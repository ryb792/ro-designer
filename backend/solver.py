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
import json
import math
from dataclasses import dataclass, field
from collections import defaultdict, deque

import numpy as np
from scipy.optimize import root, least_squares

from hydraulic_models import PerformanceCurve, filmtec_osmotic_bar, filmtec_temperature_factor, number

# ---------- 物性常数（常温常压水，方案 2.0：当常数） ----------
RHO = 1000.0        # kg/m^3
MU = 1.002e-3      # Pa·s（20°C）
GRAVITY = 9.80665  # m/s²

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
    ports: tuple[tuple[str, str], tuple[str, str] | None] | None = None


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
        self.wire_ports = []
        self.ideal_ports = []
        self.atm: int = None
        self.warnings: list = []
        self.errors: list = []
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

    def _pressure_boundary(self, ji: int, pressure: float):
        junction = self.junctions[ji]
        if junction.is_boundary and not math.isclose(junction.p_fixed, pressure, abs_tol=1e-8):
            ports = "、".join(f"{node}:{port}" for node, port in junction.members)
            self.errors.append(f"同一水力连接点有不同的固定压力（{junction.p_fixed:g} 与 {pressure:g} bar）：{ports}。"
                               "请用实际管路或有压降的元件分开两个边界。")
            return
        junction.is_boundary = True
        junction.p_fixed = pressure

    def _path(self, element, suffix, kind, start, end, params, *, internal_target=None):
        ports = element.junc_of_port
        target_junction = ports[end] if end is not None else internal_target
        self.paths.append(Path(f'{element.id}:{suffix}', kind, ports[start], target_junction,
                               params, ((element.id, start), (element.id, end) if end is not None else None)))

    def _curve(self, element, key):
        points = element.params.get(key)
        if points is None:
            return None
        try:
            return PerformanceCurve.read(points, pump=key == 'pump_curve')
        except ValueError as error:
            self.warnings.append(f'{element.name}（{element.id}）：{error}。沿用通用简化模型。')
            return None

    def _filmtec(self, element):
        params = element.params
        if params.get('temperature_model') is None:
            return None
        if params['temperature_model'] != 'filmtec':
            self.warnings.append(f'{element.name}（{element.id}）：温度修正模型未知，沿用通用简化模型。')
            return None
        temperature = params.get('test_temperature_c')
        recovery = params.get('test_recovery_pct')
        test_tds = params.get('test_tds_ppm')
        rejection = params.get('rejection')
        pressure = params.get('p_test')
        if not (number(temperature) and 0 <= temperature <= 100 and number(recovery) and 0 <= recovery < 100 and
                number(test_tds) and test_tds >= 0 and number(rejection) and 0 <= rejection <= 100 and
                number(pressure) and pressure > 0 and number(params.get('gpd')) and params['gpd'] > 0):
            self.warnings.append(f'{element.name}（{element.id}）：额定温度、回收率或膜额定测试参数不足，沿用通用简化模型。')
            return None
        # Product ratings normally specify feed pressure against atmospheric permeate outlet.
        # The existing membrane_dp is a channel coefficient, not a rated test pressure loss.
        net_test_pressure = pressure - filmtec_osmotic_bar(test_tds, temperature, rejection / 100, recovery / 100)
        if net_test_pressure <= 0:
            self.warnings.append(f'{element.name}（{element.id}）：额定净驱动压力须大于零，沿用通用简化模型。')
            return None
        return {'temperature': temperature, 'net_test_pressure': net_test_pressure}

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
                self.wire_ports.append((a, b))
                self._merge([self._pid(*a), self._pid(*b)])
            else:
                self.warnings.append(f"水路连线端点悬空：{a[0]}:{a[1]} ↔ {b[0]}:{b[1]}，忽略该线")

        # 4) Legacy ideal fittings merge nodes. Measured fittings retain separate ports.
        fitting_curves = {}
        for eid, e in self.elems.items():
            if e.model == "merge":
                curve = self._curve(e, 'loss_curve')
                if curve is not None and len(e.junc_of_port) >= 2:
                    fitting_curves[eid] = curve
                else:
                    ports = [(eid, port) for port in e.junc_of_port]
                    self.ideal_ports.extend((ports[0], other) for other in ports[1:])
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
                    self._pressure_boundary(j, float(e.params.get("p_in", 2.5)))
            elif e.model == "tank":
                j = e.junc_of_port.get("in")
                if j is None:
                    continue
                if e.params.get("mode", "charging") == "charging":
                    self._pressure_boundary(j, float(e.params.get("p_now", 2.2)))

        # 7) 流量路径
        fallbacks = set()
        for eid, e in self.elems.items():
            p = e.params
            jp = e.junc_of_port
            if e.model == 'merge':
                curve = fitting_curves.get(eid)
                if curve is None:
                    if len(jp) > 1:
                        fallbacks.add('接头理想汇流')
                elif len(jp) == 2:
                    inlet, outlet = jp
                    self._path(e, 'fitting', 'kq2', inlet, outlet, {'curve': curve, 'scale': 1.0})
                else:
                    center = self._junc(self._pid(eid, '_center'))
                    for port in jp:
                        self._path(e, f'fitting_{port}', 'kq2', port, None,
                                   {'curve': curve, 'scale': 0.5}, internal_target=center)
                    self.warnings.append(f'{e.name}（{eid}）：多端口曲线按各端口分担等效压降，分支阻力为估计。')
                continue
            if e.model in ("source_p", "electrical", "tank"):
                if e.model == 'tank' and p.get('capacity_l') is None:
                    fallbacks.add('压力桶标称容积换算')
                continue
            if e.model == "kq2":
                if "open" in p and not p["open"]:
                    continue  # 阀关死
                k = (float(p.get("dp_rated", 0.1)) / max(float(p.get("q_rated", 1.0)), 1e-6) ** 2)
                scale = 1.0 + 9.0 * float(p.get('clog', 0) or 0.0)
                curve = self._curve(e, 'loss_curve')
                if curve is None:
                    fallbacks.add('滤芯/阀件额定点平方阻力')
                    if isinstance(p.get('model_ref'), dict):
                        self.warnings.append(f'{e.name}（{eid}）：流阻按额定流量与压降的单个标定点估算，其他流量的压降待实测。')
                self._path(e, 'main', 'kq2', 'in', 'out', {'k': k * scale, 'curve': curve, 'scale': scale})
            elif e.model == "orifice":
                c = float(p.get("q_rated", 1.0)) / math.sqrt(max(float(p.get("dp_rated", 1.0)), 1e-6))
                c *= (float(p.get("open_pct", 100)) / 100.0)
                if c <= 1e-9:
                    continue
                outlet = jp.get('out')
                curve = self._curve(e, 'loss_curve')
                scale = float(p.get('open_pct', 100)) / 100
                curve_params = {'curve': curve, 'scale': 1.0, 'flow_scale': scale}
                if outlet is not None and len(self.junctions[outlet].members) > 1:
                    self._path(e, 'out', 'kq2', 'in', 'out', {'k': 1 / c ** 2, **curve_params})
                else:
                    # Legacy drawings terminate waste and flush valves at atmosphere.
                    self._path(e, 'atm', 'orifice', 'in', None, {'c': c, **curve_params}, internal_target=self.atm)
            elif e.model == "check":
                c = float(p.get("q_rated", 1.0)) / math.sqrt(max(float(p.get("dp_rated", 0.1)), 1e-6))
                self._path(e, 'chk', 'check', 'in', 'out',
                           {'c': c, 'crack': float(p.get('crack_p', 0.05)),
                            'curve': self._curve(e, 'loss_curve'), 'scale': 1.0})
            elif e.model == "pipe":
                diameter_mm = p.get("inner_diameter_mm")
                d = (PIPE_ID_M.get(p.get("size", "2分"), 0.0043) if diameter_mm is None
                     else float(diameter_mm) / 1000)
                if not math.isfinite(d) or d <= 0:
                    raise ValueError(f"管路 {eid} 的内径必须为正数")
                length = float(p.get("length_m", 0.5))
                elevation_mm = float(p.get("elevation_change_mm", 0))
                if not math.isfinite(length) or length < 0 or not math.isfinite(elevation_mm):
                    raise ValueError(f"管路 {eid} 的长度与高差必须为有效数值")
                curve = self._curve(e, 'loss_curve')
                reference = p.get('loss_reference_length_m')
                roughness = p.get('roughness_mm')
                minor_loss = p.get('minor_loss_k')
                if ((roughness is not None and (not number(roughness) or roughness < 0 or roughness >= d * 1000)) or
                        (minor_loss is not None and (not number(minor_loss) or minor_loss < 0))):
                    self.warnings.append(f'{e.name}（{eid}）：管壁粗糙度或局部阻力系数无效，使用通用管道参数。')
                    roughness, minor_loss = None, None
                if curve is not None and reference is not None and (not number(reference) or reference <= 0):
                    self.warnings.append(f'{e.name}（{eid}）：流阻曲线参考长度须为正数，沿用通用管阻模型。')
                    curve = None
                if curve is None and roughness is None:
                    fallbacks.add('管道通用摩阻')
                elif curve is not None and reference is None:
                    self.warnings.append(f'{e.name}（{eid}）：流阻曲线未提供参考长度，直接使用整段压降。')
                self._path(e, 'pipe', 'pipe', 'in', 'out',
                           {'d': d, 'L': length, 'curve': curve,
                            'scale': length / reference if curve and reference else 1.0,
                            'relative_roughness': 3.5e-4 if roughness is None else roughness / (d * 1000),
                            'minor_loss': minor_loss or 0.0, 'elevation_bar': RHO * GRAVITY * elevation_mm / 1e8})
            elif e.model == "pump":
                if not p.get("on", True):
                    continue  # 泵断电：阻断
                qw = max(float(p.get("q_work", 0.5)), 1e-3)
                pw = float(p.get("p_work", 5.5))
                h0 = float(p.get("h0", 8.0))
                k = max((h0 - pw) / qw ** 2, 1e-6)
                curve = self._curve(e, 'pump_curve')
                if curve is None:
                    fallbacks.add('泵通用扬程曲线')
                self._path(e, 'pump', 'pump', 'in', 'out', {'h0': h0, 'k': k, 'curve': curve})
            elif e.model == "regulator":
                self._path(e, 'reg', 'reg_line', 'in', 'out',
                           {'k': float(p.get('k_local', 0.02)), 'p_set': float(p.get('p_set', 3.0)),
                            'curve': self._curve(e, 'loss_curve'), 'scale': 1.0})
            elif e.model == "ro_mem":
                gpd = float(p.get("gpd", 75))
                p_test = float(p.get("p_test", 4.14))
                test_tds = p.get("test_tds_ppm")
                test_tds = TDS_TEST_REF if test_tds is None else float(test_tds)
                if not math.isfinite(test_tds) or test_tds < 0:
                    raise ValueError(f"RO 膜 {eid} 的额定测试进水 TDS 必须为非负数")
                q_rated_lmin = gpd * GPD2LMIN
                a_coef = q_rated_lmin / max(p_test - osmotic_bar(test_tds), 0.5)
                filmtec = self._filmtec(e)
                if filmtec is None:
                    fallbacks.add('RO 膜通用模型（无温度修正）')
                else:
                    a_coef = q_rated_lmin / filmtec['net_test_pressure']
                self._path(e, 'perm', 'ro_perm', 'in', 'perm',
                           {'a': a_coef, 'rej': float(p.get('rejection', 97)) / 100.0,
                            'filmtec': filmtec, 'conc_j': jp['conc']})
                self._path(e, 'chan', 'ro_channel', 'in', 'conc', {'kd': float(p.get('membrane_dp', 0.1))})
            else:
                self.warnings.append(f"元件 {eid}（{e.name}）模型 {e.model} 未实现，忽略")
        if fallbacks:
            self.warnings.append('部分元件沿用简化模型：' + '、'.join(sorted(fallbacks)) + '。')


# ============================================================
# 特性方程（压降形式：ΔP_model(Q)）
# ============================================================
def churchill_f(re: float, eps_over_d=3.5e-4) -> float:
    re = max(re, 1e-8)
    a = (2.457 * math.log(1.0 / ((7.0 / re) ** 0.9 + 0.27 * eps_over_d))) ** 16
    b = (37530.0 / re) ** 16
    return 8.0 / re if re < 1e-6 else ((8.0 / re) ** 12 + 1.0 / (a + b) ** 1.5) ** (1.0 / 12.0)


def dp_pipe_of_q(q_abs_lmin: float, d: float, L: float, relative_roughness=3.5e-4, minor_loss=0.0) -> float:
    a = math.pi * d * d / 4.0
    v = (q_abs_lmin / 60000.0) / a
    if v <= 0:
        return 0.0
    re = RHO * v * d / MU
    f = churchill_f(re, relative_roughness)
    return (f * (L / d) + minor_loss) * RHO * v * v / 2.0 / 1e5


def _water_sources(net: Network, default: float, dynamic=False):
    feeds = [(e.junc_of_port["out"], e.params.get("tds_in", default), e.params.get('temperature_c'))
             for e in net.elems.values() if e.model == 'source_p']
    if dynamic:
        feeds.extend((e.junc_of_port["in"], e.params.get("tds_tank"), None)
                     for e in net.elems.values()
                     if e.model == "tank" and e.params.get("mode") == "charging")
    adjacent = {}
    for path in net.paths:
        if path.kind == "ro_perm" or net.atm in (path.j_from, path.j_to):
            continue
        adjacent.setdefault(path.j_from, []).append(path.j_to)
        adjacent.setdefault(path.j_to, []).append(path.j_from)

    groups = {}

    def sources(junction):
        if junction not in groups:
            visited = {junction}
            pending = [junction]
            while pending:
                for neighbor in adjacent.get(pending.pop(), []):
                    if neighbor not in visited:
                        visited.add(neighbor)
                        pending.append(neighbor)
            group = tuple((tds, temp) for j, tds, temp in feeds if j in visited)
            groups.update(dict.fromkeys(visited, group))
        return groups[junction]

    return sources


def _fluid(sources, default):
    tds = {float(tds) for tds, _ in sources if tds is not None}
    temperatures = {float(temp) for _, temp in sources if number(temp) and 0 <= temp <= 100}
    return max(tds, default=default), min(temperatures, default=None), len(tds) > 1, len(temperatures) > 1


def _curve_loss(path, flow):
    parameters = path.params
    point = abs(flow) / parameters.get('flow_scale', 1.0)
    return math.copysign(parameters['scale'] * parameters['curve'].value(point), flow)


def _rated_range_warnings(net, pressures, flows, sources):
    warnings = set()
    by_element = {}
    for path, flow in zip(net.paths, flows, strict=True):
        eid = path.id.split(':', 1)[0]
        by_element.setdefault(eid, []).append((path, flow))
        curve = path.params.get('curve')
        if curve and not curve.includes(abs(flow) / path.params.get('flow_scale', 1.0)):
            element = net.elems[eid]
            warnings.add(f'{element.name}（{eid}）：流量超出曲线实测范围 '
                         f'{curve.flows[0]:g}–{curve.flows[-1]:g} L/min，区间外结果为外推估计。')

    for eid, element in net.elems.items():
        params = element.params
        reference = params.get('model_ref')
        ranges = reference.get('ranges') if isinstance(reference, dict) else None
        needs_rated_pressure = element.model == 'tank' and params.get('rated_bar') is not None
        paths = by_element.get(eid, [])
        if not isinstance(ranges, dict) and not needs_rated_pressure:
            continue
        active = next((path for path, _ in paths if path.kind == 'ro_perm'), None)
        active = active or (paths[0][0] if paths else None)
        inlet = next((element.junc_of_port[key] for key in ('in', 'out') if key in element.junc_of_port),
                     active.j_from if active else None)
        if inlet is None:
            continue
        tank_pressure = pressures[inlet]
        rated = params.get('rated_bar')
        if needs_rated_pressure and (not number(rated) or rated <= 0 or
                                     number(params.get('p_pre')) and rated <= params['p_pre']):
            warnings.add(f'{element.name}（{eid}）：额定表压必须大于预充表压。')
        elif needs_rated_pressure and tank_pressure > rated + 1e-8:
            warnings.add(f'{element.name}（{eid}）：桶压超出额定表压 {rated:g} bar。')
        if not isinstance(ranges, dict):
            continue
        water_tds, temperature, _, _ = _fluid(sources(inlet), None)
        metrics = {'temperature_c': temperature, 'feed_tds_ppm': water_tds,
                   'feed_pressure_bar': tank_pressure, 'inlet_pressure_bar': tank_pressure,
                   'tank_pressure_bar': tank_pressure, 'pressure_bar': tank_pressure}
        if paths:
            reference_flow = max(abs(flow) for _, flow in paths)
            if element.model == 'ro_mem':
                reference_flow = max(sum(float(flow) for _, flow in paths), 0.0)
            pressure_drop = (pressures[active.j_from] - pressures[active.j_to])
            metrics.update(flow_lmin=reference_flow, feed_flow_lmin=reference_flow,
                           head_bar=-pressure_drop, pressure_drop_bar=abs(pressure_drop))
        for name, bounds in ranges.items():
            if name not in metrics or not isinstance(bounds, (list, tuple)) or len(bounds) != 2:
                continue
            value = metrics[name]
            lower, upper = bounds
            if number(value) and (number(lower) and value < lower - 1e-8 or number(upper) and value > upper + 1e-8):
                warnings.add(f'{element.name}（{eid}）：{name} 超出型号适用范围 '
                             f'[{lower if lower is not None else "未设下限"}, {upper if upper is not None else "未设上限"}]。')
            elif name == 'temperature_c' and value is None:
                warnings.add(f'{element.name}（{eid}）：未提供可判定的实际水温，无法校验型号适用温度。')
    return sorted(warnings)


# ============================================================
# 单次水力求解（给定驱动状态）
# ============================================================
def _solve_hydraulic(graph: dict, lib: dict, drive: dict | None,
                     tds_in_default: float = 300.0, *, dynamic=False, warm_start=None, transport=False):
    """返回 (result, internals)。internals=None 表示求解失败。"""
    net = Network(graph, lib, drive)
    if transport:
        net.transport_paths = tuple(net.paths)
    warn = list(net.warnings)
    if net.errors:
        return _err(" ".join(net.errors), warn), None

    used = set()
    for pa in net.paths:
        used.add(pa.j_from)
        used.add(pa.j_to)
    live = [i for i, j in enumerate(net.junctions) if i != net.atm
            and (i in used or (j.is_boundary and len(j.members) > 1))]

    if not dynamic and not any(net.junctions[i].is_boundary for i in live):
        return _err("网络中没有进水源或水路完全断开（请添加「进水三通球阀」并用连线接入水路）", warn), None

    # 无流动工况：静压传播（无压降），仍产出完整结果与压力场
    if not net.paths:
        p = np.array([j.p_fixed if j.is_boundary else np.nan for j in net.junctions])
        q_vals = np.zeros(0)
        sources = _water_sources(net, tds_in_default, dynamic)
        warn += _rated_range_warnings(net, p, q_vals, sources)
        tds_map = _propagate_tds(net, p, q_vals, live, strict=dynamic)
        summary = _summary(net, p, q_vals, tds_map)
        res = {"ok": True,
               "warnings": warn + ["当前工况无流动：进水源相连的管段保持静压，隔离区压力未知"],
               "checks": _checks(net, p, summary), "nodes": _nodes_out(net, live, p, tds_map),
               "elements": [], "summary": summary, "residual_max": 0.0}
        return res, {"net": net, "p": p, "live": live, "q_vals": q_vals, "frozen_j": set(),
                     "tds_map": tds_map}

    # ---- 死水区 + 关死止逆阀的迭代处理 ----
    # 1) 无真源连通分量 = 死水区（泵断电后的膜腔等），剔除；
    # 2) 止逆阀"反向关死"是解相关的（桶压顶住才关）：解出后检测到反向关死
    #    → 删路径 → 重新分量分析 → 重解，直到稳定。
    frozen_j = set()
    feed_tds_by_path = {}
    filmtec_conditions = {}

    def smooth_plus(v: float, eps: float) -> float:
        return 0.5 * (v + math.sqrt(v * v + eps * eps))

    def dp_model(pa: Path, q: float, eps: float) -> float:
        pr, k = pa.params, pa.kind
        qp = smooth_plus(q, eps)
        if k == "kq2":
            return _curve_loss(pa, q) if pr.get('curve') else pr['k'] * q * abs(q)
        if k == "orifice":
            return _curve_loss(pa, qp) if pr.get('curve') else (qp / pr['c']) ** 2
        if k == "pump":
            return -pr['curve'].value(qp, pump=True) if pr.get('curve') else -(pr['h0'] - pr['k'] * qp * qp)
        if k == "ro_perm":
            return osmotic_bar(feed_tds_by_path[pa.id][0]) + q / pr["a"]
        if k == "ro_channel":
            return pr["kd"] * q
        if k == "pipe":
            s = 1.0 if q >= 0 else -1.0
            friction = (_curve_loss(pa, q) if pr.get('curve') else
                        s * dp_pipe_of_q(abs(q), pr['d'], pr['L'], pr['relative_roughness'], pr['minor_loss']))
            return friction + pr['elevation_bar']
        raise ValueError(k)

    def path_residual(pa: Path, q: float, p, eps: float, q_concentrate=0.0) -> float:
        dp_actual = p[pa.j_from] - p[pa.j_to]
        if pa.kind == "check":
            # 正向时使用开启压差加流阻，关闭时 Q=0 且压差低于开启值。
            flow = max(q, 0.0)
            loss = _curve_loss(pa, flow) if pa.params.get('curve') else (flow / pa.params['c']) ** 2
            pressure_slack = pa.params['crack'] + loss - dp_actual
            return min(q, pressure_slack)
        if pa.kind == "reg_line":
            # 正向出口取设定压力与全开能达到的压力中的较低值。
            # 另有压力源抬高下游压力时关阀，保留下游自身的边界条件。
            flow = max(q, 0.0)
            loss = _curve_loss(pa, flow) if pa.params.get('curve') else pa.params['k'] * flow ** 2
            flow_slack = loss - dp_actual
            setting_slack = p[pa.j_to] - pa.params["p_set"]
            return min(q, max(flow_slack, setting_slack))
        if pa.id in filmtec_conditions:
            temperature, tcf_ratio = filmtec_conditions[pa.id]
            forward_permeate = max(0.0, q)
            forward_feed = forward_permeate + max(0.0, q_concentrate)
            # Bound the low-recovery concentration approximation near dry outlets.
            recovery = min(0.8, forward_permeate / forward_feed) if forward_feed > 1e-9 else 0.0
            osmotic = filmtec_osmotic_bar(feed_tds_by_path[pa.id][0], temperature, pa.params['rej'], recovery)
            avg_channel_loss = (p[pa.j_from] - p[pa.params['conc_j']]) / 2
            return osmotic + q / (pa.params['a'] * tcf_ratio) + avg_channel_loss - dp_actual
        if (dynamic and pa.kind in ('orifice', 'pump')) or (pa.kind == 'pump' and pa.params.get('curve')):
            return min(q, dp_model(pa, q, eps) - dp_actual)
        return dp_model(pa, q, eps) - dp_actual

    def analyze_components():
        """返回 (frozen_j, frozen_paths)：无真源连通分量及其路径"""
        adj = {}
        for qi, pa in enumerate(net.paths):
            if net.atm in (pa.j_from, pa.j_to):
                continue  # 各出口共享大气压力边界，不代表出口之间有水力连通
            adj.setdefault(pa.j_from, []).append(pa.j_to)
            adj.setdefault(pa.j_to, []).append(pa.j_from)

        def is_true_source(ji):
            j = net.junctions[ji]
            return j.is_boundary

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
        p_fixed = np.full(len(net.junctions), np.nan)
        for ji in [*live_active, net.atm]:
            if net.junctions[ji].is_boundary:
                p_fixed[ji] = net.junctions[ji].p_fixed
        unknowns = [ji for ji in live_active if not net.junctions[ji].is_boundary]
        jidx = {ji: n for n, ji in enumerate(unknowns)}
        n_p, n_q = len(jidx), len(net.paths)
        path_indexes = {path.id: index for index, path in enumerate(net.paths)}
        concentration_indexes = {path.id: path_indexes.get(path.id.removesuffix(':perm') + ':chan')
                                 for path in net.paths if path.id in filmtec_conditions}
        if n_p + n_q == 0:
            return p_fixed, np.zeros(0), None, 0.0
        x0 = np.zeros(n_p + n_q)
        hops = _bfs_hops(net, live_active)
        src_j = [i for i in live_active if net.junctions[i].is_boundary]
        p_src = net.junctions[src_j[0]].p_fixed if src_j else 2.5
        for ji, n in jidx.items():
            x0[n] = max(p_src * (1.0 - 0.10 * hops.get(ji, 6)), 0.05)
        for qi, pa in enumerate(net.paths):
            if pa.kind == "pump":
                x0[n_p + qi] = 0.5
            elif pa.kind in ("orifice", "ro_perm", "ro_channel"):
                x0[n_p + qi] = 0.2
            elif pa.kind == "reg_line":
                if pa.j_to in jidx:
                    pin = p_fixed[pa.j_from] if pa.j_from not in jidx else x0[jidx[pa.j_from]]
                    x0[jidx[pa.j_to]] = min(pin, pa.params["p_set"])
            else:
                x0[n_p + qi] = 0.1

        def pressures(x: np.ndarray) -> np.ndarray:
            p = p_fixed.copy()
            for ji, n in jidx.items():
                p[ji] = x[n]
            return p

        def residual(x: np.ndarray, eps: float = 0.0) -> np.ndarray:
            p = pressures(x)
            r = np.zeros(n_p + n_q)
            accum = np.zeros(len(net.junctions))
            for qi, pa in enumerate(net.paths):
                q = x[n_p + qi]
                accum[pa.j_from] -= q
                accum[pa.j_to] += q
            for ji, n in jidx.items():
                r[n] = accum[ji]
            for qi, pa in enumerate(net.paths):
                channel = concentration_indexes.get(pa.id)
                concentrate = float(x[n_p + channel]) if channel is not None else 0.0
                r[n_p + qi] = path_residual(pa, float(x[n_p + qi]), p, eps, concentrate)
            return r

        if warm_start is not None:
            p_guess, q_guess = warm_start
            if all(net.junctions[j].id in p_guess for j in jidx) and all(pa.id in q_guess for pa in net.paths):
                guess = np.array([p_guess[net.junctions[j].id] for j in jidx]
                                 + [q_guess[pa.id] for pa in net.paths])
                candidate = root(residual, guess, method="hybr", options={"xtol": 1e-10}).x
                hard_res = float(np.max(np.abs(residual(candidate))))
                if math.isfinite(hard_res) and hard_res < 1e-8:
                    return pressures(candidate), candidate[n_p:], None, hard_res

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
        return pressures(x), x[n_p:], None, hard_res

    last_hard_res = 0.0
    while True:
        frozen_j, frozen_paths = analyze_components()
        if frozen_paths:
            warn.append(f"检测到无源死水区（泵断电/阀门隔离后的封闭水段）：{len(frozen_paths)} 条路径无流动，"
                        "该区段压力不确定（N/A）。")
            net.paths = [pa for qi, pa in enumerate(net.paths) if qi not in frozen_paths]
            continue
        sources = _water_sources(net, tds_in_default, dynamic)
        feed_tds_by_path = {path.id: _fluid(sources(path.j_from), tds_in_default)
                            for path in net.paths if path.kind == 'ro_perm'}
        filmtec_conditions = {}
        membrane_warnings = []
        for path in net.paths:
            filmtec = path.params.get('filmtec')
            if not filmtec:
                continue
            _, temperature, _, multiple_temperatures = feed_tds_by_path[path.id]
            rated_temp = filmtec['temperature']
            element = net.elems[path.id.split(':', 1)[0]]
            if temperature is None:
                temperature = rated_temp
                membrane_warnings.append(f'{element.name}（{element.id}）：未填写实际进水温度，暂用额定测试水温。')
            elif multiple_temperatures:
                membrane_warnings.append(f'{element.name}（{element.id}）：连通多个不同水温的进水源，采用较低水温估算。')
            tcf_ratio = filmtec_temperature_factor(temperature) / filmtec_temperature_factor(rated_temp)
            filmtec_conditions[path.id] = temperature, tcf_ratio
        if filmtec_conditions:
            membrane_warnings.append('RO 膜通量按净驱动压力与 FilmTec 温度修正估算，脱盐率沿用额定值。')
        p, q_vals, err, last_hard_res = solve_core()
        if err:
            return _err(err, warn), None
        # 移除已关闭的止逆阀后重新识别被隔离的水段，避免输出无解的残留压力。
        newly_closed = []
        for qi, pa in enumerate(net.paths):
            if pa.kind != "check":
                continue
            dp = p[pa.j_from] - p[pa.j_to]
            if abs(q_vals[qi]) <= 1e-6 and dp <= pa.params["crack"] + 1e-8:
                newly_closed.append(qi)
        if newly_closed:
            closed_names = "、".join(
                (net.elems.get(net.paths[qi].id.split(":")[0]).name or net.paths[qi].id)
                for qi in newly_closed if net.paths[qi].id.split(":")[0] in net.elems)
            warn.append(f"止逆阀被下游压力顶住关死（不导通）：{closed_names}")
            net.paths = [pa for qi, pa in enumerate(net.paths) if qi not in set(newly_closed)]
            continue
        break
    if any(multiple for _, _, multiple, _ in feed_tds_by_path.values()):
        warn.append("膜进水侧连通多个不同 TDS 的进水源，渗透压采用其中较高 TDS 估算。")
    warn += membrane_warnings
    warn += _rated_range_warnings(net, p, q_vals, sources)
    live_active = [ji for ji in live if ji not in frozen_j]

    tds_map = _propagate_tds(net, p, q_vals, live_active, strict=dynamic)
    elems_out = _elements_out(net, p, q_vals)
    summary = _summary(net, p, q_vals, tds_map)
    if filmtec_conditions and summary['recovery_pct'] > 80:
        warn.append('RO 膜回收率超过低回收率近似范围，水质与流量属于外推估计。')
    checks = _checks(net, p, summary)

    res = {"ok": True, "warnings": warn, "checks": checks,
           "nodes": _nodes_out(net, live_active, p, tds_map, frozen=frozen_j),
           "elements": elems_out, "summary": summary,
           "residual_max": last_hard_res}
    return res, {"net": net, "p": p, "live": live_active, "q_vals": q_vals,
                 "frozen_j": frozen_j, "tds_map": tds_map}


# ============================================================
# 顶层：水-电耦合控制迭代
# ============================================================
def dynamic_hydraulics(graph, lib, contacts, tank_id, warm_start=None, *, transport=False, capture_edge_flows=False):
    """Solve one hydraulic snapshot with contacts held in their supplied positions.

    Dynamics owns contact transitions. Holding them here gives its event locator
    the hydraulic conditions immediately before a switch changes the circuit.
    """
    electrical = solve_electric(graph, lib, contacts)
    group_of = {"pump": "pump", "solenoid_inlet": "inlet",
                "flush_kit": "flush", "flush_valve_2way": "flush"}
    drive = {}
    if electrical["sources"]:
        for load in electrical["loads"]:
            if load["wired"]:
                drive.setdefault(group_of[load["comp_id"]], {})[load["id"]] = load["powered"]
    result, raw = _solve_hydraulic(graph, lib, drive, 0.0, dynamic=True, warm_start=warm_start,
                                   transport=transport)
    if raw is None:
        raise ValueError(result["error"])

    net, p, q, tds = (raw[key] for key in ("net", "p", "q_vals", "tds_map"))
    if not np.isfinite(q).all() or not math.isfinite(result["residual_max"]):
        raise ValueError("水力求解得到无效流量或残差")
    active_pressure = {j: float(p[j]) for j in raw["live"] if math.isfinite(p[j])}
    flows = {"inlet": 0.0, "faucet": 0.0, "waste": 0.0, "membrane": 0.0, "flush": 0.0, "tank": 0.0}
    flow_by_component = {}
    switches, pumps, valves = {}, {}, {}
    net_flow = _junction_flows(net, q)
    tank = net.elems[tank_id]
    tank_j = tank.junc_of_port["in"]
    if tank.params.get("mode") == "charging":
        flows["tank"] = float(net_flow[tank_j])
    sources = {tank_j} if tank.params.get("mode") == "charging" else set()
    for eid, e in net.elems.items():
        if e.model == "source_p":
            j = e.junc_of_port["out"]
            if j in sources:
                raise ValueError(f"固定压力边界共用同一水力节点，无法区分元件 {eid} 的净流量")
            sources.add(j)
            flow_by_component[eid] = -float(net_flow[j])
            flows["inlet"] += flow_by_component[eid]
        elif e.comp_id in ("high_switch", "low_switch"):
            switches[eid] = {"pressure_bar": active_pressure.get(e.junc_of_port.get("in")),
                             "type": e.comp_id, "p_on": float(e.params["p_on"]), "p_off": float(e.params["p_off"])}
        elif e.comp_id == "pump":
            pumps[eid] = bool(e.params.get("on", True))
        elif e.comp_id in ("solenoid_inlet", "flush_valve_2way", "flush_kit"):
            valves[eid] = bool(e.params.get("open") if "open" in e.params else e.params.get("open_pct", 0))
    flush_tds = {}
    for path, flow in zip(net.paths, q, strict=True):
        eid = path.id.split(":", 1)[0]
        comp = net.elems[eid].comp_id
        if path.j_to == net.atm:
            flows["faucet" if comp == "faucet" else "waste"] += float(flow)
        if path.kind == "ro_perm":
            flows["membrane"] += float(flow)
        if comp in ("flush_kit", "flush_valve_2way"):
            flows["flush"] += abs(float(flow))
            if abs(flow) > 1e-9:
                flush_tds[eid] = tds.get(path.j_from if flow > 0 else path.j_to)
        flow_by_component[path.id] = float(flow)
    snapshot = {"flows_lmin": flows, "component_flows_lmin": flow_by_component, "switches": switches,
            "pumps": pumps, "valves": valves, "tank_tds_ppm": tds.get(tank_j),
            "tank_port_pressure_bar": active_pressure.get(tank_j), "flush_source_tds_ppm": flush_tds,
            "residual_max": result["residual_max"], "warnings": result["warnings"],
            "warm_start": ({net.junctions[j].id: value for j, value in active_pressure.items()},
                           {path.id: float(flow) for path, flow in zip(net.paths, q, strict=True)})}
    if transport:
        snapshot["_transport"] = net
    if capture_edge_flows:
        snapshot["_edge_flow_state"] = net, q
    return snapshot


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
        if internals is not None:
            res['edge_flows_lmin'] = edge_flows(internals['net'], internals['q_vals'])
        return res

    # ---------- 水-电耦合定点迭代 ----------
    hp_closed, lp_closed = {}, {}
    contact_memory = {"high_switch": hp_closed, "low_switch": lp_closed}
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
            contacts_at_switch = contact_memory.get(e.comp_id)
            if contacts_at_switch is None:
                continue
            # 即使初次求解已隔离，仍应使用设定触点记忆，而非默认闭合。
            prev = contacts_at_switch.setdefault(eid, e.params.get("contact_now") != "open")
            j = e.junc_of_port.get("in")
            if j is None or j in frozen_j or j not in live_set:
                continue
            p_val = float(internals["p"][j])
            if e.comp_id == "high_switch":
                p_off = float(e.params.get("p_off", 2.5))
                p_on = float(e.params.get("p_on", 2.0))
                if p_val >= p_off:
                    hp_closed[eid] = False
                elif p_val <= p_on:
                    hp_closed[eid] = True
                else:
                    hp_closed[eid] = prev
            elif e.comp_id == "low_switch":
                p_off = float(e.params.get("p_off", 0.5))
                p_on = float(e.params.get("p_on", 0.8))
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
    res['edge_flows_lmin'] = edge_flows(internals['net'], internals['q_vals'])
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
        live = set(internals["live"])
        for eid, e in internals["net"].elems.items():
            if e.comp_id in ("high_switch", "low_switch"):
                j = e.junc_of_port.get("in")
                closed = (hp or {}).get(eid, True) if e.comp_id == "high_switch" else (lp or {}).get(eid, True)
                p_off = float(e.params.get("p_off", 2.5 if e.comp_id == "high_switch" else 0.5))
                p_on = float(e.params.get("p_on", 2.0 if e.comp_id == "high_switch" else 0.8))
                pv = round(float(internals["p"][j]), 3) if j in live else None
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


def _propagate_tds(net: Network, p, q_vals, live, *, strict=False) -> dict:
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
    net_flow = _junction_flows(net, q_vals)
    tank_sources = {}
    for eid, e in net.elems.items():
        if e.comp_id == "inlet":
            j = e.junc_of_port.get("out")
            # A pressure boundary receiving reverse flow is a sink. It does not
            # replace the TDS of the water arriving from the tank or another feed.
            if j is not None and (not strict or net_flow[j] < -1e-9):
                tds = e.params.get("tds_in", 300.0)
                fixed_src[j] = None if strict and tds is None else float(tds)
        elif e.comp_id == "tank" and e.params.get("mode", "charging") == "charging":
            # 桶只在净放水时向该接点提供桶内水；正在充桶时接点 TDS 由进流水决定。
            j = e.junc_of_port.get("in")
            if j is not None and net_flow[j] < -1e-9:
                tds = e.params.get("tds_tank", 12.0)
                tank_sources[j] = (-net_flow[j], None if strict and tds is None else float(tds))

    est = {ji: fixed_src.get(ji) for ji in live}   # None = 未知（不回退 300）
    for _ in range(300):
        aq = {j: flow for j, (flow, tds) in tank_sources.items() if tds is not None}
        aqt = {j: flow * tds for j, (flow, tds) in tank_sources.items() if tds is not None}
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
                # 反渗时产水回流已在进膜节点混合，由浓水通道带走。
                t_out = t_src + max(qp, 0.0) * (t_src - tp) / qc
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
            if strict and (a is None or b is None):
                diff = math.inf
                continue
            diff = max(diff, abs((a or 0.0) - (b or 0.0)))
        est = new_est
        if diff < 1e-10:
            break
    if strict:
        # A known stream mixed with any unknown contributing stream is still unknown.
        unknown = {j for j, value in fixed_src.items() if value is None and net_flow[j] < -1e-9}
        unknown.update(j for j, (_, tds) in tank_sources.items() if tds is None)
        adjacency = {}
        for path, q in zip(net.paths, q_vals, strict=True):
            if abs(q) > 1e-9:
                source, target = (path.j_from, path.j_to) if q > 0 else (path.j_to, path.j_from)
                adjacency.setdefault(source, []).append(target)
        pending = list(unknown)
        while pending:
            j = pending.pop()
            est[j] = None
            for target in adjacency.get(j, []):
                if target not in unknown:
                    unknown.add(target)
                    pending.append(target)
    return est


def _junction_flows(net, q_vals):
    """Signed, unrounded inflow from all paths incident on each hydraulic node."""
    net_flow = np.zeros(len(net.junctions))
    for path, q in zip(net.paths, q_vals, strict=True):
        net_flow[path.j_from] -= q
        net_flow[path.j_to] += q
    return net_flow


def edge_flows(net, q_vals):
    """Project solved component flows onto uniquely determined drawn connections."""
    if not net.wire_ports:
        return {}
    balance = defaultdict(float)
    for path, q in zip(net.paths, q_vals, strict=True):
        if path.ports is not None:
            start, end = path.ports
            balance[start] -= float(q)
            if end is not None:
                balance[end] += float(q)

    # Pressure boundaries are the only ports whose local injections the model
    # does not explicitly solve. Count them separately on either side of a cut.
    uncertain = defaultdict(int)
    for elem in net.elems.values():
        if elem.model == 'source_p':
            uncertain[elem.id, 'out'] = 1
        elif elem.model == 'tank' and elem.params.get('mode', 'charging') == 'charging':
            uncertain[elem.id, 'in'] = 1

    links = net.wire_ports + net.ideal_ports
    adjacency = defaultdict(list)
    for i, (a, b) in enumerate(links):
        adjacency[a].append((i, b))
        adjacency[b].append((i, a))

    # A bridge is the only connection across its cut, so mass conservation
    # determines its flow if all pressure boundaries are on one side. An
    # ideal cycle has no pressure drop to determine its internal split.
    visit, low, projected = {}, {}, {}
    for root in adjacency:
        if root in visit:
            continue
        bridges = []
        visit[root] = low[root] = len(visit)
        stack = [(root, -1, iter(adjacency[root]))]
        while stack:
            port, parent_edge, neighbors = stack[-1]
            neighbor = next(neighbors, None)
            if neighbor is None:
                stack.pop()
                if stack:
                    parent = stack[-1][0]
                    balance[parent] += balance[port]
                    uncertain[parent] += uncertain[port]
                    low[parent] = min(low[parent], low[port])
                    if parent_edge < len(net.wire_ports) and low[port] > visit[parent]:
                        bridges.append((parent_edge, port))
                continue
            index, other = neighbor
            if index == parent_edge:
                continue
            if other in visit:
                low[port] = min(low[port], visit[other])
            else:
                visit[other] = low[other] = len(visit)
                stack.append((other, index, iter(adjacency[other])))

        for index, side in bridges:
            if uncertain[side] == 0:
                flow = balance[side]
            elif uncertain[side] == uncertain[root]:
                flow = balance[side] - balance[root]
            else:
                continue
            a, b = links[index]
            key = json.dumps((*a, *b), ensure_ascii=False, separators=(',', ':'))
            signed = flow if side == a else -flow
            projected[key] = 0.0 if abs(signed) <= 1e-8 else signed
    return projected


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
                feed_tds = tds_map.get(pa.j_from)
                if q_vals[qi] > 1e-9 and feed_tds is not None:
                    perm_tds = feed_tds * (1.0 - pa.params["rej"])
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
        "waste_ratio": round(waste_ratio, 2) if waste_ratio is not None else None,
        "perm_tds_ppm": round(float(perm_tds), 1) if perm_tds is not None else None,
        "conc_tds_ppm": round(float(conc_tds), 1) if conc_tds is not None else None,
        "pump_dp_bar": round(pump_dp, 3) if pump_dp is not None else None,
        "pump_q_lmin": round(pump_q, 4) if pump_q is not None else None,
        "pump_running": pump_on,
        "mem_in_p_bar": round(mem_in_p, 3) if mem_in_p is not None else None,
        "_conc_q_raw": float(conc_q),
    }


def _checks(net: Network, p, summary) -> list:
    checks = []
    for eid, e in net.elems.items():
        if e.comp_id in ("high_switch", "low_switch"):
            j = e.junc_of_port.get("in")
            if j is None or not math.isfinite(p[j]):
                checks.append({"element": eid, "name": e.name, "detail": "压力未知",
                               "state": "无可计算的连接压力，无法判断触点状态", "triggered": False})
                continue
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
        elif e.comp_id == "ro_mem":
            ji = e.junc_of_port["in"]
            if not math.isfinite(p[ji]):
                continue
            feed_pressure = float(p[ji])
            rated_test_pressure = float(e.params.get("p_test", 4.14))
            pressure_limit = e.params.get("p_max_bar")
            detail = f"进水 {feed_pressure:.2f} bar / 额定测试 {rated_test_pressure:g} bar"
            if isinstance(pressure_limit, (int, float)) and math.isfinite(pressure_limit) and pressure_limit > 0:
                exceeds = feed_pressure > pressure_limit
                checks.append({"element": eid, "name": "膜进水压力",
                               "detail": f"{detail} / 输入上限 {pressure_limit:g} bar",
                               "state": "超过所输入的膜压力上限" if exceeds else "在所输入的膜压力上限内",
                               "triggered": exceeds})
            else:
                checks.append({"element": eid, "name": "膜进水压力", "detail": detail,
                               "state": "额定测试压力用于估算通量，使用上限请查所选膜的规格书", "triggered": False})
    if (summary.get("perm_flow_lmin") or 0) > 1e-6:
        no_concentrate = (summary.get("_conc_q_raw") or 0) <= 1e-6
        checks.append({"element": "-", "name": "回收率",
                       "detail": f"{summary['recovery_pct']:.1f}%",
                       "state": "产水时无有效浓水流出，请检查浓水出口和阀门，再使用产水结果"
                       if no_concentrate else "按实际膜型号、进水水质和厂家规定复核设计回收率",
                       "triggered": bool(no_concentrate)})
    return checks
