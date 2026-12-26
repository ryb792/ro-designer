# -*- coding: utf-8 -*-
"""纯水置换冲洗拓扑验证（用户实际设计）：
水路：inlet → PP → UDF → CTO → 低压开关 → 进水电磁阀 → 泵 → RO膜
      RO纯水 → 止逆阀 → 高压开关 → 三通A ─┬→ 桶球阀 → 压力桶
                                        └→ T33 → 鹅颈龙头
      RO浓水 → 废水比阀（全开）→ 排放
纯水冲洗通路（用户新增）：三通A → 纯水冲洗阀(双端口，通电) → RO 进水端三通B
      三通B ─┬→ 泵出水侧（进水电磁阀断电=关 → 泵侧隔离）
             └→ RO 膜进水口
冲洗时：电脑板 pure_flush 模式 → 泵断电、进水阀断电关、冲洗阀通电开
      水流：桶(2.5) → 桶球阀 → 三通A → 纯水冲洗阀 → 膜进水端 → 膜壳 → 浓水口 → 废水阀全开 → 排放
验证点：冲洗流量、膜进水/浓水 TDS = 桶内水 12、泵停（负载断电）、产水侧不受污染
"""
import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / "backend"))

import solver  # noqa: E402

LIB = json.loads((BASE / "backend" / "data" / "components.json").read_text(encoding="utf-8"))


def pure_flush_graph(faucet_open=0, tank_mode="charging", p_now=2.5,
                    冲洗阀开=True, p_in=2.5):
    """用户实际系统（无电脑板）：
    泵回路：电源+ → 低压开关触点 → 高压开关触点 → 泵 → 电源−（经典有桶机接法）
    冲洗阀：YYC-2s 延时继电器周期供电——稳态用「手动开关」表达当前相位（冲洗中=开）
    纯水冲洗通路：桶 → 三通A → 冲洗阀 → RO 进水端三通B ─┬→ 泵出水侧（泵停+泵头单向阀隔离）
                                                      └→ RO 膜进水口 → 膜壳 → 废水阀全开 → 排放
    高压开关上游逆止阀（用户加装）：用水放水正向传导触发制水；冲洗放水反向隔离不触发
    """
    nodes = [
        {"id": "n1", "component_id": "inlet", "params": {"p_in": p_in, "tds_in": 300}},
        {"id": "n2", "component_id": "pp", "params": {}},
        {"id": "n3", "component_id": "udf", "params": {}},
        {"id": "n4", "component_id": "cto", "params": {}},
        {"id": "n5", "component_id": "low_switch", "params": {"p_off": 0.5, "p_on": 0.8}},
        {"id": "n20", "component_id": "solenoid_inlet", "params": {}},
        {"id": "n6", "component_id": "pump",
         "params": {"h0": 8.0, "q_work": 0.6, "p_work": 5.0, "current_a": 1.5}},
        {"id": "n7", "component_id": "ro_mem",
         "params": {"gpd": 75, "p_test": 4.14, "rejection": 97, "membrane_dp": 0.1}},
        {"id": "n8", "component_id": "check_valve", "params": {}},
        {"id": "n9", "component_id": "high_switch",
         "params": {"p_off": 2.5, "p_on": 2.0, "contact_now": "open"}},
        {"id": "n10", "component_id": "tee", "params": {}},           # 三通A（纯水主路/桶出口）
        {"id": "n11", "component_id": "ball_valve", "params": {}},
        {"id": "n12", "component_id": "tank",
         "params": {"mode": tank_mode, "volume_g": 3.2, "p_pre": 0.4,
                    "p_now": p_now, "tds_tank": 12}},
        {"id": "n23", "component_id": "check_valve", "params": {}},   # 高压开关前逆止阀（用户加装）
        {"id": "n13", "component_id": "t33", "params": {}},
        {"id": "n14", "component_id": "faucet", "params": {"open_pct": faucet_open}},
        {"id": "n24", "component_id": "flush_valve_2way",
         "params": {"open": 冲洗阀开, "q_rated": 1.5, "dp_rated": 2.0, "current_a": 0.3}},
        {"id": "n25", "component_id": "tee", "params": {}},           # RO 进水端三通B
        {"id": "n26", "component_id": "tee", "params": {}},           # 龙头和冲洗分流三通
        {"id": "n15", "component_id": "ratio_valve",
         "params": {"open_pct": 100}},                                # 废水阀全开（冲洗排放）
        {"id": "n17", "component_id": "power", "params": {"max_a": 2.0}},
    ]
    water = [
        ("n1", "out", "n2", "in"), ("n2", "out", "n3", "in"), ("n3", "out", "n4", "in"),
        ("n4", "out", "n5", "in"), ("n5", "out", "n20", "in"), ("n20", "out", "n6", "in"),
        ("n7", "perm", "n8", "in"),
        ("n8", "out", "n10", "p1"),
        ("n10", "p2", "n11", "in"), ("n11", "out", "n12", "in"),
        # 用水支路：三通A → 分流三通 → 逆止阀B(n23) → 高压开关(n9) → T33 → 鹅颈龙头
        ("n10", "p3", "n26", "p1"), ("n26", "p2", "n23", "in"),
        ("n23", "out", "n9", "in"),
        ("n9", "out", "n13", "in"), ("n13", "out", "n14", "in"),
        # RO 浓水 → 废水阀全开 → 排放
        ("n7", "conc", "n15", "in"),
        # 纯水冲洗通路：分流三通 → 冲洗阀(n24) → RO 进水端三通B(n25)
        ("n26", "p3", "n24", "in"),
        ("n24", "out", "n25", "p1"), ("n25", "p2", "n7", "in"),
        ("n6", "out", "n25", "p3"),
    ]
    wires = [
        # 泵回路：电源+ → 低压开关 → 高压开关 → 泵 → 电源−（无电脑板，触点串联直接控制）
        ("n17", "e_plus", "n5", "e1"),
        ("n5", "e2", "n9", "e1"),
        ("n9", "e2", "n6", "e_plus"),
        ("n6", "e_minus", "n17", "e_minus"),
    ]
    edges = [{"from_node": a, "from_port": b, "to_node": c, "to_port": d}
             for (a, b, c, d) in water + wires]
    return {"nodes": nodes, "edges": edges}


def show(tag, r):
    print(f"\n=== {tag} ===")
    if not r.get("ok"):
        print("FAIL:", r.get("error"))
        return
    s = r["summary"]
    c = r["control"]
    print(f"  泵运转: {s['pump_running']} | 产水 {s['perm_flow_lmin']} | 膜压 {s['mem_in_p_bar']}")
    print(f"  产水TDS {s['perm_tds_ppm']} | 浓水TDS {s['conc_tds_ppm']} | 龙头 {s['faucet_flow_lmin']}")
    print("  负载: " + " | ".join(
        f"{ld['name']}={'通电' if ld['powered'] else '断电'}" for ld in c["loads"]))
    fl = next((e for e in r['elements'] if e['comp_id'] == 'flush_valve_2way'), None)
    if fl: print(f"  纯水冲洗阀流量: {fl['q_lmin']} L/min")
    rin = next((n for n in r['nodes'] if any(m.startswith('n25:') for m in n['members'])), None)
    if rin: print(f"  膜进水端三通 TDS: {rin['tds_ppm']}")
    for a in c.get("actions", []):
        print(f"  ▸ {a}")


def main():
    graph = pure_flush_graph()
    node_ids = [node["id"] for node in graph["nodes"]]
    assert len(node_ids) == len(set(node_ids)), "方案元件 ID 不得重复"
    water_endpoints = []
    for edge in graph["edges"]:
        for end in ("from", "to"):
            port = edge[f"{end}_port"]
            if not port.startswith("e"):
                water_endpoints.append((edge[f"{end}_node"], port))
    assert len(water_endpoints) == len(set(water_endpoints)), "每个水口只能连接一次"

    # 场景1：YYC-2s 冲洗周期中（冲洗阀开、桶满 2.5、龙头关）
    # 预期：泵停（桶压 2.5 ≥ 断开值 2.5，且逆止阀隔离）、冲洗流 ~0.26 L/min、膜壳被桶水置换
    r1 = solver.solve(pure_flush_graph(冲洗阀开=True, p_now=2.5), LIB)
    show("场景1 纯水置换冲洗（YYC-2s 冲洗中、桶2.5、龙头关）", r1)
    assert r1["ok"], r1.get("error")
    s1 = r1["summary"]
    assert s1["pump_running"] is False, "冲洗期间泵应停（桶压高于恢复值）"
    fl = next(e for e in r1["elements"] if e["comp_id"] == "flush_valve_2way")
    # 手算：桶压2.5驱动，链路阻力冲洗阀(K≈0.89)+膜流道(0.1)+废水阀孔口(C=0.171,34.6Q²主导)
    # → 35.5Q² ≈ 2.5 → Q ≈ 0.265 L/min（废水比阀限流孔是瓶颈）
    assert 0.15 < fl["q_lmin"] < 0.6, f"冲洗流量异常: {fl['q_lmin']}（手算 0.265）"
    rin = next(n for n in r1["nodes"] if any(m.startswith("n25:") for m in n["members"]))
    assert rin["tds_ppm"] == 12.0, f"膜进水端 TDS 应为桶水 12: {rin['tds_ppm']}"
    rconc = next(n for n in r1["nodes"] if any(m.startswith("n7:conc") for m in n["members"]))
    assert rconc["tds_ppm"] == 12.0, f"浓水口 TDS 应被置换为 12: {rconc['tds_ppm']}"
    print("  ✓ 场景1 通过：纯水置换冲洗成立（泵停、膜壳被桶水置换）")

    # 场景2：间隔期（冲洗阀关、桶 2.4、龙头开）——桶供水，泵停（2.4 > 2.0）
    r2 = solver.solve(pure_flush_graph(冲洗阀开=False, p_now=2.4, faucet_open=100), LIB)
    show("场景2 间隔期用水（桶2.4、龙头开）", r2)
    assert r2["ok"] and r2["summary"]["pump_running"] is False, "桶压 2.4 > 2.0 泵应停"
    fa2 = next(n for n in r2["nodes"] if any(m.startswith("n14:") for m in n["members"]))
    assert fa2["tds_ppm"] == 12.0, f"龙头 TDS 应为桶水 12: {fa2['tds_ppm']}"
    print("  ✓ 场景2 通过")

    # 场景3：桶压降到 1.9（< 恢复值 2.0）→ 高压开关闭合 → 泵启动制水
    r3 = solver.solve(pure_flush_graph(冲洗阀开=False, p_now=1.9, faucet_open=100), LIB)
    show("场景3 桶压 1.9 → 泵启动制水", r3)
    assert r3["ok"] and r3["summary"]["pump_running"] is True, "桶压低于恢复值泵应启动"
    assert r3["summary"]["perm_tds_ppm"] == 9.0
    hp = next(sw for sw in r3["control"]["switches"] if "高压" in sw["name"])
    assert hp["contact"] is True, "桶压 1.9 ≤ 2.0 开关应闭合"
    print("  ✓ 场景3 通过")

    # 场景4：缺水保护（进水 0.3）
    r4 = solver.solve(pure_flush_graph(冲洗阀开=False, p_in=0.3), LIB)
    show("场景4 缺水保护（进水0.3）", r4)
    assert r4["ok"] and r4["summary"]["pump_running"] is False
    lp = next(sw for sw in r4["control"]["switches"] if "低压" in sw["name"])
    assert lp["contact"] is False
    print("  ✓ 场景4 通过")

    print("\n纯水置换冲洗（YYC-2s 方案）验证 ✓")


if __name__ == "__main__":
    main()
