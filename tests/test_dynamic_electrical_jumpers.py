"""Check that drawn same-component terminal jumpers run in dynamics."""

import unittest

from test_circuit import LIB, circuit_graph, solver
from test_dynamic import request, simulate
from test_electrical_control import relay_circuit, unwire, wire


def timer_circuit_with_jumper():
    graph = relay_circuit(programmable=True)
    timer = next(node for node in graph["nodes"] if node["id"] == "relay1")
    timer.update(component_id="yyc_2s", params={"yyc_mode": "P-35", "yyc_a_s": 1.25, "yyc_b_s": 0.5})
    unwire(graph, "n17", "e_plus", "relay1", "com")
    wire(graph, "relay1", "dc_plus", "relay1", "com")
    return graph


def with_assembly_tubes(graph):
    electric = {(component["id"], port["id"]) for component in LIB["components"]
                for port in component["ports"] if port.get("elec")}
    kinds = {node["id"]: node["component_id"] for node in graph["nodes"]}
    edges = graph["edges"]
    graph["edges"] = []
    for index, edge in enumerate(edges):
        if (kinds[edge["from_node"]], edge["from_port"]) in electric:
            graph["edges"].append(edge)
            continue
        tube_id = f"tube-{index}"
        graph["nodes"].append({"id": tube_id, "component_id": "pipe", "params": {
            "length_m": 0.05, "inner_diameter_mm": 4.3,
            "elevation_change_mm": 0, "assembly_route": True}})
        graph["edges"].extend(({**edge, "to_node": tube_id, "to_port": "in"},
                               {**edge, "from_node": tube_id, "from_port": "out"}))
    return graph


class DynamicElectricalJumperTests(unittest.TestCase):
    def test_timer_jumper_drives_pump_in_schematic_and_assembly(self):
        for mode in ("schematic", "assembly"):
            with self.subTest(mode=mode):
                graph = timer_circuit_with_jumper()
                if mode == "assembly":
                    graph = with_assembly_tubes(graph)
                result = simulate(request(graph, 3, pressure_bar=1.9, mode=mode, sample_interval_s=2), LIB)
                self.assertEqual(result["status"], "completed", result["diagnostics"])
                self.assertEqual(result["elapsed_s"], 3)
                for kinds in (("relay_change",), ("pump_start", "pump_stop")):
                    changes = [(item["time_s"], item["after"]) for item in result["events"]
                               if item["kind"] in kinds]
                    self.assertEqual(changes, [(1.25, True), (1.75, False)])

    def test_invalid_connections_keep_structural_validation(self):
        cases = [("relay1", "com", "relay1", "com", "不能连接到自身"),
                 ("n6", "out", "n6", "in", "水口"),
                 ("n6", "out", "n6", "e_plus", "水路和电气端子不能相连"),
                 ("relay1", "com", "relay1", "dc_plus", "重复连线"),
                 ("relay1", "missing", "relay1", "com", "非法连线端口")]
        for source, start, target, end, diagnostic in cases:
            with self.subTest(source=source, start=start, end=end):
                graph = timer_circuit_with_jumper()
                wire(graph, source, start, target, end)
                result = simulate(request(graph, 1, pressure_bar=1.9), LIB)
                self.assertEqual(result["diagnostics"][0]["code"], "invalid_input")
                self.assertIn(diagnostic, result["diagnostics"][0]["message"])

    def test_same_source_terminal_short_still_disables_supply(self):
        graph = circuit_graph(p_now=1.9)
        wire(graph, "n17", "e_plus", "n17", "e_minus")
        electrical = solver.solve_electric(graph, LIB, {})
        self.assertTrue(any("短接" in warning for warning in electrical["warnings"]))
        self.assertFalse(electrical["load_state"]["pump"])
        result = simulate(request(graph, 1, pressure_bar=1.9), LIB)
        self.assertEqual(result["status"], "completed", result["diagnostics"])
        self.assertTrue(any("短接" in warning for warning in result["warnings"]))
        self.assertTrue(all(not row["pumps"]["n6"] for row in result["samples"]))


if __name__ == "__main__":
    unittest.main()
