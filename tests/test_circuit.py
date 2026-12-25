# -*- coding: utf-8 -*-
"""电路控制逻辑端到端测试：经典五级有桶机完整水路 + 电路接线
水路：inlet → PP → UDF → CTO → 低压开关 → 进水电磁阀 → 泵 → RO膜
      RO纯水 → 止逆阀 → 高压开关 → 三通 ─→ 桶球阀 → 压力桶
                                      └→ T33 → 鹅颈龙头
      RO浓水 → 三通 ─→ 废水比阀 → 排水
                    └→ 冲洗阀 → 排水
电路：电源(+/-) → 电脑板 DC+/DC−
      电脑板 泵输出 → 低压开关触点 → 高压开关触点 → 泵 E+/E− → 电源−（共负）
      电脑板 进阀输出 → 进水电磁阀 E+/E− → 电源−
      电脑板 冲洗输出 → 冲洗阀 E+/E− → 电源−
"""
import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / "backend"))

import solver  # noqa: E402

LIB = json.loads((BASE / "backend" / "data" / "components.json").read_text(encoding="utf-8"))


def circuit_graph(faucet_open=0, tank_mode="charging", p_now=2.2, p_in=2.5,
                  action="make_water", supply_max_a=2.0):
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
        {"id": "n9", "component_id": "high_switch", "params": {"p_off": 2.5, "p_on": 2.0}},
        {"id": "n10", "component_id": "tee", "params": {}},
        {"id": "n11", "component_id": "ball_valve", "params": {}},
        {"id": "n12", "component_id": "tank",
         "params": {"mode": tank_mode, "volume_g": 3.2, "p_pre": 0.4, "p_now": p_now}},
        {"id": "n13", "component_id": "t33", "params": {}},
        {"id": "n14", "component_id": "faucet", "params": {"open_pct": faucet_open}},
        {"id": "n22", "component_id": "tee", "params": {}},
        {"id": "n15", "component_id": "ratio_valve", "params": {}},
        {"id": "n21", "component_id": "flush_kit", "params": {"current_a": 0.3}},
        {"id": "n16", "component_id": "controller", "params": {"action": action}},
        {"id": "n17", "component_id": "power", "params": {"max_a": supply_max_a}},
    ]
    water = [
        ("n1", "out", "n2", "in"), ("n2", "out", "n3", "in"), ("n3", "out", "n4", "in"),
        ("n4", "out", "n5", "in"), ("n5", "out", "n20", "in"), ("n20", "out", "n6", "in"),
        ("n6", "out", "n7", "in"),
        ("n7", "perm", "n8", "in"), ("n8", "out", "n9", "in"), ("n9", "out", "n10", "p1"),
        ("n10", "p2", "n11", "in"), ("n11", "out", "n12", "in"),
        ("n10", "p3", "n13", "in"), ("n13", "out", "n14", "in"),
        ("n7", "conc", "n22", "p1"), ("n22", "p2", "n15", "in"), ("n22", "p3", "n21", "in"),
    ]
    wires = [
        ("n17", "e_plus", "n16", "dc_plus"),
        ("n16", "dc_minus", "n17", "e_minus"),
        ("n16", "o_pump_p", "n5", "e1"),
        ("n5", "e2", "n9", "e1"),
        ("n9", "e2", "n6", "e_plus"),
        ("n6", "e_minus", "n17", "e_minus"),
        ("n16", "o_inlet_p", "n20", "e_plus"),
        ("n20", "e_minus", "n17", "e_minus"),
        ("n16", "o_flush_p", "n21", "e_plus"),
        ("n21", "e_minus", "n17", "e_minus"),
    ]
    edges = [{"from_node": a, "from_port": b, "to_node": c, "to_port": d}
             for (a, b, c, d) in water + wires]
    return {"nodes": nodes, "edges": edges}


def show(tag, r):
    print(f"\n===== {tag} =====")
    if not r.get("ok"):
        print("FAIL:", r.get("error"))
        return
    s = r["summary"]
    c = r["control"]
    print(f"  泵运转: {s['pump_running']} | 产水 {s['perm_flow_lmin']} L/min | 回收率 {s['recovery_pct']}%")
    print(f"  负载: " + " | ".join(
        f"{ld['name']}={'通电' if ld['powered'] else '断电'}({ld['source']})"
        for ld in c["loads"]))
    for sw in c.get("switches", []):
        print(f"  开关: {sw['name']} @ {sw['pressure_bar']} bar → {sw['state_text']}（断{sw['p_off']}/合{sw['p_on']}）")
    for a in c.get("actions", []):
        print(f"  ▸ {a}")
    if c.get("capacity"):
        cap = c["capacity"]
        print(f"  容量: {cap['total_a']}A / {cap['max_a']}A {'✓' if cap['ok'] else '✗ 超载'}")


def main():
    # 场景1 制水（桶压 2.2 < 断开 2.5）
    r1 = solver.solve(circuit_graph(p_now=2.2), LIB)
    show("场景1 制水（桶2.2，高压开关闭合）", r1)
    assert r1["ok"]
    assert r1["control"]["load_state"]["pump"] is True, "制水时泵应通电"
    assert r1["control"]["load_state"]["solenoid_inlet"] is True, "制水时进水阀应通电"
    assert r1["control"]["load_state"]["flush_kit"] is False, "制水时冲洗阀应断电"
    assert r1["summary"]["pump_running"] and 0.05 < r1["summary"]["perm_flow_lmin"] < 0.6
    assert r1["control"]["capacity"]["ok"], "1.8A 应在 2A 容量内"
    print("  ✓ 场景1 通过")

    # 场景2 满桶停机（桶压 2.6 ≥ 断开 2.5）→ 高压开关断 → 泵断电 → 保压待机
    r2 = solver.solve(circuit_graph(p_now=2.6), LIB)
    show("场景2 满桶停机（桶2.6 ≥ 2.5）", r2)
    assert r2["ok"]
    assert r2["control"]["load_state"]["pump"] is False, "满桶后泵应断电"
    assert r2["summary"]["pump_running"] is False
    assert r2["summary"]["perm_flow_lmin"] == 0, "满桶待机应无产水"
    hp = next(sw for sw in r2["control"]["switches"] if "高压" in sw["name"])
    assert hp["contact"] is False and hp["pressure_bar"] >= 2.5
    assert any("满桶" in a for a in r2["control"]["actions"])
    print("  ✓ 场景2 通过（保压待机：桶压不回落则保持停机）")

    # 场景3 用水自启（桶压回落 1.8 ≤ 恢复 2.0）→ 高压开关闭合 → 泵自启
    r3 = solver.solve(circuit_graph(p_now=1.8), LIB)
    show("场景3 用水自启（桶1.8 ≤ 恢复 2.0）", r3)
    assert r3["ok"]
    assert r3["control"]["load_state"]["pump"] is True, "桶压回落后泵应自启"
    print("  ✓ 场景3 通过")

    # 场景4 缺水保护（进水 0.3 ≤ 低压断开 0.5）→ 低压开关断 → 泵断电
    r4 = solver.solve(circuit_graph(p_in=0.3), LIB)
    show("场景4 缺水保护（进水0.3 ≤ 0.5）", r4)
    assert r4["ok"]
    assert r4["control"]["load_state"]["pump"] is False, "缺水时泵应断电"
    lp = next(sw for sw in r4["control"]["switches"] if "低压" in sw["name"])
    assert lp["contact"] is False
    assert any("缺水" in a for a in r4["control"]["actions"])
    print("  ✓ 场景4 通过")

    # 场景5 冲洗模式（电脑板 flushing → 冲洗阀通电打开）
    r5 = solver.solve(circuit_graph(action="flushing"), LIB)
    show("场景5 冲洗模式", r5)
    assert r5["ok"]
    assert r5["control"]["load_state"]["flush_kit"] is True, "冲洗模式冲洗阀应通电"
    assert r5["summary"]["conc_flow_lmin"] > r1["summary"]["conc_flow_lmin"] * 2, \
        "冲洗时废水（浓水+冲洗）应远大于制水"
    print("  ✓ 场景5 通过")

    # 场景6 待机（电脑板 standby → 输出全关）
    r6 = solver.solve(circuit_graph(action="standby"), LIB)
    show("场景6 待机", r6)
    assert r6["ok"]
    assert r6["control"]["load_state"]["pump"] is False
    assert r6["control"]["load_state"]["solenoid_inlet"] is False
    print("  ✓ 场景6 通过")

    # 场景7 容量超载告警（电源 max 1.0A < 泵1.5+阀0.3=1.8A）
    r7 = solver.solve(circuit_graph(supply_max_a=1.0), LIB)
    show("场景7 电源容量不足", r7)
    assert r7["ok"]
    assert r7["control"]["capacity"]["ok"] is False
    assert any("容量不足" in w for w in r7["control"]["warnings"])
    print("  ✓ 场景7 通过")

    print("\n全部电路控制场景通过 ✓")


if __name__ == "__main__":
    main()
