# -*- coding: utf-8 -*-
"""端到端测试：典型五级有桶机水路（方案第一期验收场景）
水路：inlet → PP → UDF → CTO → 低压开关 → 泵 → RO膜
      RO纯水 → 止逆阀 → 高压开关 → 三通 ─→ 桶球阀 → 压力桶(充桶2.2bar)
                                        └→ T33 → 鹅颈龙头(关/开)
      RO浓水 → 废水比阀 → 排水
"""
import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / "backend"))

import solver  # noqa: E402

LIB = json.loads((BASE / "backend" / "data" / "components.json").read_text(encoding="utf-8"))


def typical_graph(faucet_open=0, tank_mode="charging", p_now=2.2, pump_on=True):
    nodes = [
        {"id": "n_inlet", "component_id": "inlet", "params": {"p_in": 2.5, "tds_in": 300}},
        {"id": "n_pp", "component_id": "pp", "params": {}},
        {"id": "n_udf", "component_id": "udf", "params": {}},
        {"id": "n_cto", "component_id": "cto", "params": {}},
        {"id": "n_lowsw", "component_id": "low_switch", "params": {}},
        {"id": "n_pump", "component_id": "pump",
         "params": {"on": pump_on, "h0": 8.0, "q_work": 0.6, "p_work": 5.0}},
        {"id": "n_ro", "component_id": "ro_mem",
         "params": {"gpd": 75, "p_test": 4.14, "rejection": 97, "membrane_dp": 0.1}},
        {"id": "n_chk", "component_id": "check_valve", "params": {}},
        {"id": "n_highsw", "component_id": "high_switch", "params": {"p_off": 2.5}},
        {"id": "n_tee", "component_id": "tee", "params": {}},
        {"id": "n_tankv", "component_id": "ball_valve", "params": {}},
        {"id": "n_tank", "component_id": "tank",
         "params": {"mode": tank_mode, "volume_g": 3.2, "p_pre": 0.4, "p_now": p_now}},
        {"id": "n_t33", "component_id": "t33", "params": {}},
        {"id": "n_faucet", "component_id": "faucet", "params": {"open_pct": faucet_open}},
        {"id": "n_ratio", "component_id": "ratio_valve", "params": {}},
    ]
    edges = [
        {"from_node": "n_inlet", "from_port": "out", "to_node": "n_pp", "to_port": "in"},
        {"from_node": "n_pp", "from_port": "out", "to_node": "n_udf", "to_port": "in"},
        {"from_node": "n_udf", "from_port": "out", "to_node": "n_cto", "to_port": "in"},
        {"from_node": "n_cto", "from_port": "out", "to_node": "n_lowsw", "to_port": "in"},
        {"from_node": "n_lowsw", "from_port": "out", "to_node": "n_pump", "to_port": "in"},
        {"from_node": "n_pump", "from_port": "out", "to_node": "n_ro", "to_port": "in"},
        {"from_node": "n_ro", "from_port": "perm", "to_node": "n_chk", "to_port": "in"},
        {"from_node": "n_chk", "from_port": "out", "to_node": "n_highsw", "to_port": "in"},
        {"from_node": "n_highsw", "from_port": "out", "to_node": "n_tee", "to_port": "p1"},
        {"from_node": "n_tee", "from_port": "p2", "to_node": "n_tankv", "to_port": "in"},
        {"from_node": "n_tankv", "from_port": "out", "to_node": "n_tank", "to_port": "in"},
        {"from_node": "n_tee", "from_port": "p3", "to_node": "n_t33", "to_port": "in"},
        {"from_node": "n_t33", "from_port": "out", "to_node": "n_faucet", "to_port": "in"},
        {"from_node": "n_ro", "from_port": "conc", "to_node": "n_ratio", "to_port": "in"},
    ]
    return {"nodes": nodes, "edges": edges}


def show(tag, res):
    print(f"\n===== {tag} =====")
    if not res.get("ok"):
        print("FAIL:", res.get("error"))
        for w in res.get("warnings", []):
            print("  warn:", w)
        return
    s = res["summary"]
    print(f"  膜进水压力   : {s['mem_in_p_bar']} bar")
    print(f"  产水流量     : {s['perm_flow_lmin']} L/min ({s['perm_flow_lmin']/solver.GPD2LMIN:.0f} GPD 等效)")
    print(f"  废水流量     : {s['conc_flow_lmin']} L/min")
    print(f"  回收率       : {s['recovery_pct']} %")
    print(f"  废水比(废:纯): {s['waste_ratio']}")
    print(f"  产水 TDS     : {s['perm_tds_ppm']} ppm")
    print(f"  浓水 TDS     : {s['conc_tds_ppm']} ppm")
    print(f"  泵           : ΔP={s['pump_dp_bar']} bar @ Q={s['pump_q_lmin']} L/min")
    print(f"  龙头流量     : {s['faucet_flow_lmin']} L/min")
    print(f"  残差         : {res['residual_max']:.2e}")
    for c in res["checks"]:
        flag = "!!" if c["triggered"] else "--"
        print(f"  检查 {flag} {c['name']}: {c['state']}（{c['detail']}）")
    for w in res["warnings"]:
        print("  warn:", w)


def main():
    # 工况1：制水充桶（龙头关、桶背压2.2、泵开）
    r1 = solver.solve(typical_graph(faucet_open=0), LIB)
    show("工况1 制水充桶（龙头关、桶压2.2）", r1)
    s1 = r1["summary"]
    assert r1["ok"], "工况1 求解失败"
    assert 0.05 < s1["perm_flow_lmin"] < 0.6, f"产水量异常: {s1['perm_flow_lmin']}"
    assert 0.2 < s1["conc_flow_lmin"] < 1.2, f"废水量异常: {s1['conc_flow_lmin']}"
    assert 10 <= s1["recovery_pct"] <= 45, f"回收率异常: {s1['recovery_pct']}"
    assert s1["perm_tds_ppm"] < 15, f"产水TDS异常: {s1['perm_tds_ppm']}"
    assert r1["residual_max"] < 1e-6, "残差未达标"
    print("  ✓ 工况1 通过")

    # 工况2：用水（龙头开、桶2.2、泵开）
    r2 = solver.solve(typical_graph(faucet_open=100), LIB)
    show("工况2 用水（龙头开、桶2.2）", r2)
    assert r2["ok"], "工况2 求解失败"
    s2 = r2["summary"]
    assert s2["faucet_flow_lmin"] > 0.3, f"龙头流量异常: {s2['faucet_flow_lmin']}"
    print("  ✓ 工况2 通过")

    # 工况3：龙头开 + 桶断开（无桶直冲）
    r3 = solver.solve(typical_graph(faucet_open=100, tank_mode="closed"), LIB)
    show("工况3 无桶直冲（龙头开、桶断开）", r3)
    assert r3["ok"], "工况3 求解失败"
    print("  ✓ 工况3 通过")

    # 工况4：泵关（停机）
    r4 = solver.solve(typical_graph(faucet_open=100, pump_on=False), LIB)
    show("工况4 泵关闭", r4)
    assert r4["ok"], "工况4 求解失败"
    print("  ✓ 工况4 通过")

    # 工况5：PP 棉全堵（clog=1）
    g5 = typical_graph(faucet_open=0)
    for n in g5["nodes"]:
        if n["id"] == "n_pp":
            n["params"]["clog"] = 1.0
    r5 = solver.solve(g5, LIB)
    show("工况5 PP棉全堵（clog=1）", r5)
    s5 = r5["summary"]
    assert r5["ok"], "工况5 求解失败"
    # 物理预期：隔膜泵会自动补偿前置压差（升压随流量下降而增大），
    # 产水量几乎不变；真实影响是泵前压力下降（低压开关处）与泵负荷增大。
    # 本版泵为理想抛物线（方案 5.2 已声明局限），不模拟失速。
    p1_low = next(c["detail"] for c in r1["checks"] if c["name"] == "低压开关")
    p5_low = next(c["detail"] for c in r5["checks"] if c["name"] == "低压开关")
    v1 = float(p1_low.split("位置压力 ")[1].split(" bar")[0])
    v5 = float(p5_low.split("位置压力 ")[1].split(" bar")[0])
    assert v5 < v1 - 0.05, f"PP全堵后泵前压力应下降: {v5} vs {v1}"
    print(f"  ✓ 工况5 通过：泵前压力 {v1:.2f} → {v5:.2f} bar（产水量被泵补偿，符合隔膜泵特性）")

    # 工况6：压力扫描（进水压力 1.0~3.5）
    print("\n===== 工况6 进水压力扫描 =====")
    for pin in [1.0, 1.5, 2.0, 2.5, 3.0, 3.5]:
        g = typical_graph(faucet_open=0)
        for n in g["nodes"]:
            if n["id"] == "n_inlet":
                n["params"]["p_in"] = pin
        r = solver.solve(g, LIB)
        if r["ok"]:
            s = r["summary"]
            print(f"  进水 {pin:.1f} bar → 产水 {s['perm_flow_lmin']:.3f} L/min, "
                  f"膜压 {s['mem_in_p_bar']} bar, 回收率 {s['recovery_pct']}%")
        else:
            print(f"  进水 {pin:.1f} bar → FAIL: {r['error']}")
    print("\n全部测试通过 ✓")


if __name__ == "__main__":
    main()
