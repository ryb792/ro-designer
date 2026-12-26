import json
import sys
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
import solver

LIB = json.loads((BACKEND / "data/components.json").read_text(encoding="utf-8"))


def node(node_id, component_id, **params):
    return {"id": node_id, "component_id": component_id, "params": params}


def connect(source, target, from_port="out", to_port="in"):
    return {"from_node": source, "from_port": from_port, "to_node": target, "to_port": to_port}


def series(source, middle, end):
    return solver.solve({"nodes": [source, middle, end],
                         "edges": [connect("source", "part"), connect("part", "end")]}, LIB)


class SimulationModelsTests(unittest.TestCase):
    def pressure(self, result, port):
        self.assertTrue(result["ok"], result.get("error"))
        return next(j["pressure_bar"] for j in result["nodes"] if port in j["members"])

    def test_regulator_limits_outlet_at_positive_flow(self):
        source = node("source", "inlet", p_in=6)
        outlet = node("end", "faucet")
        for setting in (2.5, 3.5):
            solved = series(source, node("part", "regulator", p_set=setting), outlet)
            self.assertAlmostEqual(self.pressure(solved, "part:out"), setting, places=4)
            self.assertGreater(solved["summary"]["faucet_flow_lmin"], 0)

    def test_waste_valve_preserves_direct_discharge_and_honors_a_connected_outlet(self):
        source = node("source", "inlet", p_in=1)
        valve = node("part", "ratio_valve", q_rated=1, dp_rated=1)
        legacy = solver.solve({"nodes": [source, valve], "edges": [connect("source", "part")]}, LIB)
        self.assertTrue(legacy["ok"], legacy.get("error"))
        self.assertEqual(next(e["q_lmin"] for e in legacy["elements"] if e["id"] == "part"), 1)

        connected = series(source, valve, node("end", "drain_outlet", q_rated=1, dp_rated=1))
        self.assertAlmostEqual(self.pressure(connected, "part:out"), 0.5)
        measured = {item["id"]: item["q_lmin"] for item in connected["elements"]}
        self.assertAlmostEqual(measured["part"], 2 ** -0.5, places=4)
        self.assertEqual(measured["part"], measured["end"])

    def test_regulator_neither_boosts_pressure_nor_backfeeds(self):
        source = node("source", "inlet", p_in=2)
        regulator = node("part", "regulator", p_set=2.5, k_local=0.02)
        open_result = series(source, regulator, node("end", "faucet"))
        p_out = self.pressure(open_result, "part:out")
        q = open_result["summary"]["faucet_flow_lmin"]
        self.assertGreater(q, 0)
        self.assertAlmostEqual(p_out, 2 - 0.02 * q * q, delta=1e-4)

        tank_result = series(source, regulator, node("end", "tank", p_now=3))
        self.assertEqual(self.pressure(tank_result, "source:out"), 2)
        self.assertEqual(self.pressure(tank_result, "end:in"), 3)
        self.assertAlmostEqual(next(e["q_lmin"] for e in tank_result["elements"] if e["id"] == "part"), 0)

    def test_closed_check_valve_allows_different_static_pressures(self):
        source = node("source", "inlet", p_in=2)
        for tank_pressure in (1.98, 3):
            solved = series(source, node("part", "check_valve", crack_p=0.05),
                            node("end", "tank", p_now=tank_pressure))
            self.assertEqual(self.pressure(solved, "source:out"), 2)
            self.assertEqual(self.pressure(solved, "end:in"), tank_pressure)
            self.assertFalse(any(e["id"] == "part" for e in solved["elements"]))

    def test_check_valve_resistance_applies_in_forward_flow(self):
        solved = series(node("source", "inlet", p_in=2),
                        node("part", "check_valve", crack_p=0.05, q_rated=1, dp_rated=0.1),
                        node("end", "tank", p_now=1.85))
        self.assertTrue(solved["ok"], solved.get("error"))
        check = next(e for e in solved["elements"] if e["id"] == "part")
        self.assertAlmostEqual(check["q_lmin"], 1.0, places=4)
        self.assertAlmostEqual(check["dp_bar"], 0.15, places=4)

    def test_signed_tube_elevation_changes_static_pressure_at_zero_flow(self):
        source = node("source", "inlet", p_in=2)
        closed_faucet = node("end", "faucet", open_pct=0)
        for mm in (-700, 0, 700):
            solved = series(source, node("part", "pipe", length_m=1, elevation_change_mm=mm), closed_faucet)
            self.assertAlmostEqual(self.pressure(solved, "end:in"), 2 - 0.0980665 * mm / 1000, places=4)
            self.assertAlmostEqual(solved["elements"][0]["q_lmin"], 0)

    def test_height_and_friction_act_together_under_flow(self):
        source = node("source", "inlet", p_in=2)
        faucet = node("end", "faucet")
        q = []
        for mm in (-700, 0, 700):
            solved = series(source, node("part", "pipe", length_m=1, elevation_change_mm=mm), faucet)
            self.assertTrue(solved["ok"], solved.get("error"))
            q.append(solved["summary"]["faucet_flow_lmin"])
        self.assertGreater(q[0], q[1])
        self.assertGreater(q[1], q[2])

    def test_two_fixed_pressures_cannot_share_one_ideal_connection(self):
        solved = solver.solve({"nodes": [node("source", "inlet", p_in=2),
                                         node("end", "tank", p_now=3)],
                               "edges": [connect("source", "end")]}, LIB)
        self.assertFalse(solved["ok"])
        self.assertIn("不同的固定压力", solved["error"])

    def test_tank_tds_does_not_replace_product_water_during_charging(self):
        source = node("source", "inlet", p_in=5, tds_in=300)
        membrane = node("membrane", "ro_mem", rejection=97)
        tank = node("tank", "tank", p_now=2, tds_tank=28)
        waste = node("waste", "ratio_valve")
        solved = solver.solve({
            "nodes": [source, membrane, tank, waste],
            "edges": [connect("source", "membrane"), connect("membrane", "tank", "perm"),
                      connect("membrane", "waste", "conc")],
        }, LIB)
        self.assertTrue(solved["ok"], solved.get("error"))
        self.assertGreater(solved["summary"]["perm_flow_lmin"], 0)
        tds = next(j["tds_ppm"] for j in solved["nodes"] if "tank:in" in j["members"])
        self.assertEqual(tds, 9)
        self.assertEqual(solved["summary"]["perm_tds_ppm"], 9)

    def test_discharging_tank_supplies_its_stored_tds(self):
        solved = solver.solve({
            "nodes": [node("tank", "tank", p_now=2, tds_tank=28), node("tap", "faucet")],
            "edges": [connect("tank", "tap", "in")],
        }, LIB)
        self.assertTrue(solved["ok"], solved.get("error"))
        self.assertGreater(solved["summary"]["faucet_flow_lmin"], 0)
        self.assertEqual(next(j["tds_ppm"] for j in solved["nodes"] if "tap:in" in j["members"]), 28)

    def test_membrane_limits_use_an_explicit_rating_and_flag_a_closed_waste_path(self):
        solved = solver.solve({
            "nodes": [node("source", "inlet", p_in=5),
                      node("membrane", "ro_mem", p_test=4.5, p_max_bar=4.8),
                      node("tap", "faucet")],
            "edges": [connect("source", "membrane"), connect("membrane", "tap", "perm")],
        }, LIB)
        self.assertTrue(solved["ok"], solved.get("error"))
        self.assertGreater(solved["summary"]["perm_flow_lmin"], 0)
        self.assertEqual(solved["summary"]["waste_ratio"], 0)
        rated = next(check for check in solved["checks"] if check["name"] == "膜进水压力")
        self.assertIn("额定测试 4.5", rated["detail"])
        self.assertTrue(rated["triggered"])
        recovery = next(check for check in solved["checks"] if check["name"] == "回收率")
        self.assertIn("无有效浓水", recovery["state"])
        self.assertIs(recovery["triggered"], True)
        json.dumps(solved, allow_nan=False)

    def test_disconnected_inlet_tds_does_not_change_membrane_flow(self):
        graph = {
            "nodes": [node("source", "inlet", p_in=5, tds_in=300),
                      node("membrane", "ro_mem"), node("tap", "faucet"),
                      node("waste", "ratio_valve")],
            "edges": [connect("source", "membrane"), connect("membrane", "tap", "perm"),
                      connect("membrane", "waste", "conc")],
        }
        connected = solver.solve(graph, LIB)
        graph["nodes"].append(node("other-intake", "inlet", tds_in=3000))
        disconnected = solver.solve(graph, LIB)
        self.assertTrue(connected["ok"], connected.get("error"))
        self.assertGreater(connected["summary"]["perm_flow_lmin"], 0)
        self.assertEqual(connected["summary"], disconnected["summary"])

    def test_membrane_test_tds_calibrates_the_rated_flow(self):
        def flow(test_tds_ppm):
            result = solver.solve({
                "nodes": [node("source", "inlet", p_in=3.4, tds_in=250),
                          node("membrane", "ro_mem", gpd=75, p_test=3.4, test_tds_ppm=test_tds_ppm),
                          node("product", "tank", p_now=0), node("waste", "ratio_valve")],
                "edges": [connect("source", "membrane"), connect("membrane", "product", "perm"),
                          connect("membrane", "waste", "conc")],
            }, LIB)
            self.assertTrue(result["ok"], result.get("error"))
            return result["summary"]["perm_flow_lmin"]

        self.assertAlmostEqual(flow(250), 75 * solver.GPD2LMIN, places=4)
        self.assertEqual(flow(None), flow(500))
        self.assertGreater(flow(500), flow(250))


if __name__ == "__main__":
    unittest.main()
