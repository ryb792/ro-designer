import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import main
import solver
from report import build_report


def node(node_id, component_id, **params):
    return {"id": node_id, "component_id": component_id, "params": params}


def connect(source, target):
    return {"from_node": source, "from_port": "out", "to_node": target, "to_port": "in"}


class SchemeTests(unittest.TestCase):
    def test_assembly_and_legacy_scheme_roundtrip(self):
        assembly = {
            "version": 1,
            "cabinet": {"width": 550, "height": 500, "depth": 430},
            "placements": {"n1": {"position": [100, 40, 70], "rotation": [0, 90, 0]}},
            "tubes": {"e1": {"waypoints": [[110, 200, 20]], "outerDiameter": 6.35}},
        }
        legacy = {"nodes": [node("n1", "inlet")], "edges": []}
        graph = {**legacy, "assembly": assembly}
        with tempfile.TemporaryDirectory() as directory, patch.object(main, "SCHEMES_DIR", Path(directory)):
            name = main.save_scheme(" 水路:样品 ", {"graph": graph})["name"]
            self.assertEqual(name, "水路样品")
            self.assertEqual(main.load_scheme(name)["graph"], graph)

            main.save_scheme("旧方案", {"graph": legacy})
            self.assertEqual(main.load_scheme("旧方案")["graph"], legacy)
            self.assertEqual({item["node_count"] for item in main.list_schemes()}, {1})
            main.delete_scheme("旧方案")
            self.assertEqual([item["name"] for item in main.list_schemes()], [name])
            with self.assertRaises(HTTPException) as error:
                main.save_scheme("NUL", {"graph": graph})
            self.assertEqual(error.exception.status_code, 400)

    def test_concurrent_saves_leave_a_complete_scheme(self):
        graphs = [{"nodes": [node("n1", "inlet", p_in=value)], "edges": []} for value in range(12)]
        with tempfile.TemporaryDirectory() as directory, patch.object(main, "SCHEMES_DIR", Path(directory)):
            with ThreadPoolExecutor(max_workers=4) as pool:
                list(pool.map(lambda graph: main.save_scheme("同一方案", {"graph": graph}), graphs))
            self.assertIn(main.load_scheme("同一方案")["graph"], graphs)
            self.assertEqual([f.name for f in Path(directory).iterdir()], ["同一方案.json"])


class HydraulicTests(unittest.TestCase):
    def test_model_pipe_diameter_changes_pressure_loss(self):
        def solve(diameter=None):
            params = {"inner_diameter_mm": diameter} if diameter is not None else {}
            graph = {"nodes": [node("inlet", "inlet"), node("tube", "pipe", length_m=3, **params),
                               node("outlet", "faucet", open_pct=100)],
                     "edges": [connect("inlet", "tube"), connect("tube", "outlet")]}
            result = solver.solve(graph, main.LIB)
            self.assertTrue(result["ok"], result.get("error"))
            return next(item for item in result["elements"] if item["id"] == "tube")

        nominal = solve()
        self.assertEqual(nominal, solve(4.3))
        self.assertGreater(solve(4.0)["dp_bar"], nominal["dp_bar"])
        self.assertLess(solve(4.0)["q_lmin"], nominal["q_lmin"])

    def test_closed_faucet_keeps_source_pressure_and_switch_pressure_unknown(self):
        graph = {"nodes": [node("inlet", "inlet", p_in=2.7), node("outlet", "faucet", open_pct=0),
                           node("switch", "high_switch")], "edges": [connect("inlet", "outlet")]}
        result = solver.solve(graph, main.LIB)
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["nodes"][0]["pressure_bar"], 2.7)
        self.assertEqual(result["summary"]["faucet_flow_lmin"], 0)
        self.assertEqual(result["checks"][0]["detail"], "压力未知")
        json.dumps(result, allow_nan=False)

    def test_closed_branch_pressure_respects_check_direction_and_pipe_elevation(self):
        graph = {"nodes": [node("supply", "inlet", p_in=3), node("check", "check_valve", crack_p=0.05),
                           node("pipe", "pipe", elevation_change_mm=1000), node("switch", "high_switch"),
                           node("tap", "faucet", open_pct=0)],
                 "edges": [connect("supply", "check"), connect("check", "pipe"),
                           connect("pipe", "switch"), connect("switch", "tap")]}
        result = solver.solve(graph, main.LIB)
        sensor = next(j for j in result["nodes"] if "switch:in" in j["members"])
        self.assertAlmostEqual(sensor["pressure_bar"], 3 - 0.05 - 0.0981, places=3)
        self.assertIsNone(sensor["tds_ppm"])
        self.assertTrue(result["checks"][0]["triggered"])
        graph["edges"][0]["to_port"] = "out"
        graph["edges"][1]["from_port"] = "in"
        result = solver.solve(graph, main.LIB)
        self.assertEqual(result["checks"][0]["detail"], "压力未知")

    def test_zero_tds_reaches_the_end_of_a_steady_flow_path(self):
        graph = {"nodes": [node("inlet", "inlet", tds_in=0), node("tube", "pipe"),
                           node("filter", "pp"), node("tap", "faucet", open_pct=100)],
                 "edges": [connect("inlet", "tube"), connect("tube", "filter"), connect("filter", "tap")]}
        result = solver.solve(graph, main.LIB)
        self.assertTrue(result["ok"], result.get("error"))
        self.assertGreater(result["summary"]["faucet_flow_lmin"], 0)
        tap = next(j for j in result["nodes"] if "tap:in" in j["members"])
        self.assertEqual(tap["tds_ppm"], 0)

    def test_elevated_faucet_does_not_supply_water_back_into_the_system(self):
        graph = {"nodes": [node("inlet", "inlet", p_in=0.05), node("tube", "pipe", length_m=1,
                                                                    elevation_change_mm=1000),
                           node("tap", "faucet", open_pct=100)],
                 "edges": [connect("inlet", "tube"), connect("tube", "tap")]}
        result = solver.solve(graph, main.LIB)
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["summary"]["faucet_flow_lmin"], 0)

    def test_tank_above_pump_shutoff_head_has_a_zero_flow_equilibrium(self):
        graph = {"nodes": [node("inlet", "inlet", p_in=0.5), node("pump", "pump", h0=5, p_work=4, q_work=1),
                           node("tank", "tank", mode="charging", p_now=7)],
                 "edges": [connect("inlet", "pump"), connect("pump", "tank")]}
        result = solver.solve(graph, main.LIB)
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["summary"]["pump_q_lmin"], 0)

    def test_pdf_builds_with_check_rows_and_literal_title(self):
        graph = {"nodes": [node("inlet", "inlet", p_in=2.7), node("outlet", "faucet", open_pct=0),
                           node("switch", "high_switch")], "edges": [connect("inlet", "outlet")]}
        result = solver.solve(graph, main.LIB)
        graph["nodes"][1]["position"] = {"x": 0, "y": 5000}
        pdf = build_report({"title": "样机 <A&B>", "graph": graph, "result": result}, main.LIB)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertNotIn("position", graph["nodes"][0])


if __name__ == "__main__":
    unittest.main()
