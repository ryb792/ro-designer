"""Acceptance of the event-driven tank against actual hydraulic/circuit fixtures."""

import copy
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from dynamics import simulate
from test_circuit import LIB, circuit_graph
from test_pure_flush import pure_flush_graph


def event(time_s, component_id, parameter, value):
    return {"time_s": time_s, "component_id": component_id, "parameter": parameter, "value": value}


def params(graph, component_id):
    return next(node["params"] for node in graph["nodes"] if node["id"] == component_id)


def request(graph, duration_s, *, volume_l=None, pressure_bar=None, events=(),
            max_step_s=5, sample_interval_s=1, mode="schematic", **initial):
    if volume_l is not None:
        initial["volume_l"] = volume_l
    if pressure_bar is not None:
        initial["pressure_bar"] = pressure_bar
    return {"graph": graph, "mode": mode, "duration_s": duration_s,
            "initial_state": initial, "events": list(events),
            "integrator_options": {"max_step_s": max_step_s, "sample_interval_s": sample_interval_s}}


class DynamicAcceptanceTests(unittest.TestCase):
    def completed(self, payload):
        original = copy.deepcopy(payload)
        result = simulate(payload, LIB)
        self.assertEqual(payload, original, "Dynamic simulation mutated its input")
        self.assertTrue(result["ok"], result["diagnostics"])
        self.assertEqual(result["status"], "completed")
        self.assertAlmostEqual(result["samples"][-1]["time_s"], payload["duration_s"])
        json.dumps(result, allow_nan=False)
        return result

    def sample(self, result, time_s, phase=None):
        return next(row for row in result["samples"] if row["time_s"] == time_s and row["phase"] == phase)

    def event_time(self, result, kind, component_id):
        return next(row["time_s"] for row in result["events"]
                    if row["kind"] == kind and row["component_id"] == component_id)

    def assert_water_balance(self, result):
        totals, samples = result["totals"], result["samples"]
        stored = samples[-1]["tank_volume_l"] - samples[0]["tank_volume_l"]
        balance = totals["inlet_l"] - totals["faucet_l"] - totals["waste_l"] - stored
        self.assertAlmostEqual(balance, totals["water_balance_error_l"], delta=1e-8)
        self.assertLessEqual(abs(balance), max(0.001, abs(totals["inlet_l"]) * 0.001))

    def test_t03_empty_tank_charges_through_to_real_high_switch_stop(self):
        design = circuit_graph()
        result = self.completed(request(design, 3600, volume_l=0, sample_interval_s=60))
        samples = result["samples"]
        self.assertEqual(samples[0]["tank_volume_l"], 0)
        self.assertIsNone(samples[0]["tank_tds_ppm"])
        self.assertGreater(samples[0]["flows_lmin"]["tank"], 0)
        self.assertTrue(samples[0]["pumps"]["n6"])
        self.assertTrue(all(a["tank_volume_l"] <= b["tank_volume_l"] + 1e-10
                            for a, b in zip(samples, samples[1:])))
        stopped_at = self.event_time(result, "pump_stop", "n6")
        self.assertAlmostEqual(result["totals"]["first_full_s"], stopped_at)
        self.assertGreater(stopped_at, 0)
        before = self.sample(result, stopped_at, "before")
        after = self.sample(result, stopped_at, "after")
        self.assertAlmostEqual(before["switches"]["n9"]["pressure_bar"], 2.5, delta=0.002)
        self.assertFalse(after["switches"]["n9"]["contact"])
        self.assertFalse(after["pumps"]["n6"])
        self.assertGreater(after["tank_volume_l"], 6)
        self.assertAlmostEqual(samples[-1]["tank_tds_ppm"], 9.0, places=7)
        self.assertAlmostEqual(result["totals"]["tank_salt_balance_error_mg"], 0, delta=1e-7)
        self.assert_water_balance(result)

    def test_t04_full_tank_holds_without_pump_chatter(self):
        result = self.completed(request(circuit_graph(), 3600, pressure_bar=2.5,
                                        tds_ppm=12, sample_interval_s=120))
        start = result["samples"][0]
        for row in result["samples"]:
            self.assertAlmostEqual(start["tank_volume_l"], row["tank_volume_l"], places=10)
            self.assertEqual(row["tank_tds_ppm"], 12)
            self.assertFalse(row["pumps"]["n6"])
        self.assertEqual(result["totals"]["pump_starts"], 0)
        self.assertEqual(result["totals"]["pump_stops"], 0)
        self.assertIsNone(result["totals"]["first_full_s"])

    def test_t05_draw_then_refill_uses_actual_switch_sense(self):
        result = self.completed(request(circuit_graph(), 100, pressure_bar=2.5, capacity_l=1.2, tds_ppm=12,
                                        events=[event(3, "n14", "open_pct", 100), event(10, "n14", "open_pct", 0)]))
        started_at = self.event_time(result, "pump_start", "n6")
        stopped_at = self.event_time(result, "pump_stop", "n6")
        self.assertGreater(started_at, 3)
        self.assertLess(started_at, 10)
        before = self.sample(result, started_at, "before")
        self.assertAlmostEqual(before["switches"]["n9"]["pressure_bar"], 2, delta=0.002)
        self.assertGreater(before["tank_pressure_bar"], before["switches"]["n9"]["pressure_bar"])
        self.assertGreater(stopped_at, 10)
        self.assertAlmostEqual(result["totals"]["recovery_s"], stopped_at - started_at)
        self.assertGreater(result["totals"]["faucet_l"], 0)
        self.assertTrue(all(row["tank_volume_l"] >= 0 for row in result["samples"]))
        self.assert_water_balance(result)

    def test_t06_both_contact_states_survive_the_deadband(self):
        for contact in (True, False):
            with self.subTest(contact=contact):
                result = self.completed(request(circuit_graph(), 6, pressure_bar=2.25, contacts={"n9": contact},
                                                max_step_s=1))
                for row in result["samples"]:
                    self.assertEqual(row["switches"]["n9"]["contact"], contact)
                    self.assertEqual(row["pumps"]["n6"], contact)
                    self.assertTrue(2.0 < row["switches"]["n9"]["pressure_bar"] < 2.5)

    def test_t07_low_pressure_restore_does_not_bypass_high_switch(self):
        events = [event(2, "n1", "p_in", 0.3), event(4, "n1", "p_in", 0.6), event(6, "n1", "p_in", 2.5)]
        for initial, running in ((1.9, True), (2.6, False)):
            with self.subTest(initial=initial):
                result = self.completed(request(circuit_graph(), 9, pressure_bar=initial, events=events))
                for time_s, low_closed in ((2, False), (4, False), (6, True)):
                    sample = self.sample(result, time_s, "after")
                    self.assertEqual(sample["switches"]["n5"]["contact"], low_closed)
                    self.assertEqual(sample["pumps"]["n6"], running and low_closed)

    def test_t08_timed_pure_water_flush_consumes_tank_water_with_isolated_switch(self):
        events = [{**event(2, "n24", "open", True), "repeat_interval_s": 6},
                  {**event(5, "n24", "open", False), "repeat_interval_s": 6}]
        result = self.completed(request(pure_flush_graph(冲洗阀开=False), 13, pressure_bar=2.5,
                                        tds_ppm=12, contacts={"n9": False}, events=events))
        start, end = result["samples"][0], result["samples"][-1]
        during = self.sample(result, 2, "after")
        self.assertAlmostEqual(during["switches"]["n9"]["pressure_bar"], 2.45, places=6)
        self.assertTrue(during["switches"]["n9"]["pressure_lower_bound"])
        self.assertFalse(during["switches"]["n9"]["contact"])
        self.assertTrue(during["valves"]["n24"])
        self.assertFalse(during["pumps"]["n6"])
        self.assertAlmostEqual(during["flush_source_tds_ppm"]["n24"], 12, places=7)
        for time_s, valve_open in ((2, True), (5, False), (8, True), (11, False)):
            sample = self.sample(result, time_s, "after")
            self.assertEqual(sample["valves"]["n24"], valve_open)
            self.assertFalse(sample["switches"]["n9"]["contact"])
            self.assertFalse(sample["pumps"]["n6"])
        loss = start["tank_volume_l"] - end["tank_volume_l"]
        self.assertGreater(loss, 0.01)
        self.assertAlmostEqual(loss, result["totals"]["waste_l"], delta=0.001)
        self.assertAlmostEqual(loss, result["totals"]["flush_l"], delta=0.001)
        self.assertAlmostEqual(end["tank_tds_ppm"], 12, places=7)
        self.assertAlmostEqual(end["switches"]["n9"]["pressure_bar"], 2.45, places=6)
        self.assertLess(end["tank_pressure_bar"], start["tank_pressure_bar"])
        self.assert_water_balance(result)

    def test_check_valve_can_charge_closed_faucet_branch_and_trip_high_switch(self):
        graph = pure_flush_graph(冲洗阀开=False)
        result = self.completed(request(graph, 85, pressure_bar=2.5, capacity_l=1.2,
                                        contacts={"n9": True}, events=[event(40, "n14", "open_pct", 100),
                                                                        event(45, "n14", "open_pct", 0)]))
        stop = self.event_time(result, "pump_stop", "n6")
        before = self.sample(result, stop, "before")
        after = self.sample(result, stop, "after")
        self.assertGreater(stop, 0)
        self.assertLess(stop, 40)
        self.assertAlmostEqual(before["tank_pressure_bar"], 2.55, delta=0.002)
        self.assertAlmostEqual(before["switches"]["n9"]["pressure_bar"], 2.5, delta=0.002)
        self.assertTrue(after["switches"]["n9"]["pressure_lower_bound"])
        self.assertEqual(after["flows_lmin"]["faucet"], 0)
        self.assertFalse(after["switches"]["n9"]["contact"])
        draw = self.sample(result, 40, "after")
        self.assertFalse(draw["switches"]["n9"].get("pressure_lower_bound", False))
        self.assertGreater(draw["flows_lmin"]["faucet"], 0)
        restart = next(e["time_s"] for e in result["events"] if e["kind"] == "pump_start" and e["time_s"] >= 40)
        self.assertLess(restart, 45)
        self.assertTrue(self.sample(result, restart, "after")["pumps"]["n6"])
        self.assert_water_balance(result)

    def test_t09_concurrent_draw_and_flush_respects_wiring_and_split_flows(self):
        events = [event(2, "n24", "open", True), event(2, "n14", "open_pct", 100),
                  event(5, "n24", "open", False), event(5, "n14", "open_pct", 0)]
        result = self.completed(request(pure_flush_graph(冲洗阀开=False), 8, pressure_bar=2.3, tds_ppm=12,
                                        contacts={"n9": False}, events=events))
        during = self.sample(result, 2, "after")
        self.assertTrue(during["switches"]["n9"]["contact"])
        self.assertTrue(during["pumps"]["n6"])
        self.assertTrue(during["valves"]["n24"])
        for key in ("inlet", "faucet", "waste", "flush"):
            self.assertGreater(during["flows_lmin"][key], 0.01)
            self.assertGreater(result["totals"][f"{key}_l"], 0)
        self.assertNotAlmostEqual(during["flows_lmin"]["tank"], during["flows_lmin"]["membrane"], places=2)
        self.assert_water_balance(result)

    def test_t10_empty_boundary_stops_delivery_and_permits_refill(self):
        design = circuit_graph(faucet_open=100, p_in=0)
        events = [event(8, "n1", "p_in", 2.5), event(8, "n14", "open_pct", 0)]
        result = self.completed(request(design, 14, volume_l=0.01, tds_ppm=12, events=events))
        emptied_at = self.event_time(result, "tank_empty", "n12")
        self.assertGreater(emptied_at, 0)
        self.assertLess(emptied_at, 8)
        dry = self.sample(result, emptied_at, "after")
        self.assertEqual(dry["tank_volume_l"], 0)
        self.assertIsNone(dry["tank_tds_ppm"])
        self.assertAlmostEqual(dry["flows_lmin"]["faucet"], 0, places=8)
        self.assertEqual(self.sample(result, 8, "before")["tank_volume_l"], 0)
        self.assertGreater(result["samples"][-1]["tank_volume_l"], 0)
        self.assertTrue(all(row["tank_volume_l"] >= 0 for row in result["samples"]))
        self.assertAlmostEqual(result["totals"]["faucet_l"], 0.01, delta=0.001)
        self.assert_water_balance(result)

    def test_open_faucet_restarts_a_dry_tank_with_open_high_switch(self):
        design = pure_flush_graph(冲洗阀开=False)
        result = self.completed(request(design, 5, volume_l=0, contacts={"n9": False},
                                        events=[event(2, "n14", "open_pct", 100)]))
        before, after = (self.sample(result, 2, phase) for phase in ("before", "after"))
        self.assertFalse(before["pumps"]["n6"])
        self.assertEqual(before["flows_lmin"]["faucet"], 0)
        self.assertTrue(after["switches"]["n9"]["contact"])
        self.assertTrue(after["pumps"]["n6"])
        self.assertEqual(self.event_time(result, "pump_start", "n6"), 2)
        self.assertGreater(after["flows_lmin"]["faucet"], 0)
        self.assert_water_balance(result)

    def test_t12_salt_and_system_water_use_their_own_balances(self):
        events = [event(3, "n1", "tds_in", 450), event(9, "n14", "open_pct", 20)]
        result = self.completed(request(circuit_graph(), 18, pressure_bar=1.9, tds_ppm=12, events=events))
        initial, final = result["samples"][0], result["samples"][-1]
        totals = result["totals"]
        self.assertGreater(totals["membrane_l"], 0)
        self.assertGreater(totals["tank_salt_in_mg"], 0)
        self.assertGreater(totals["tank_salt_out_mg"], 0)
        salt_balance = (initial["tank_salt_mg"] + totals["tank_salt_in_mg"]
                        - totals["tank_salt_out_mg"] - final["tank_salt_mg"])
        self.assertAlmostEqual(salt_balance, 0, delta=1e-7)
        self.assertAlmostEqual(salt_balance, totals["tank_salt_balance_error_mg"], delta=1e-8)
        self.assertAlmostEqual(final["tank_tds_ppm"], final["tank_salt_mg"] / final["tank_volume_l"])
        self.assert_water_balance(result)

    def test_t13_halving_step_preserves_switch_time_and_water_integrals(self):
        def run(max_step):
            return self.completed(request(circuit_graph(), 150, pressure_bar=1.9, capacity_l=3,
                                          max_step_s=max_step, sample_interval_s=17))

        a, b = (run(step)["totals"] for step in (5, 2.5))
        self.assertIsNotNone(a["first_full_s"])
        self.assertIsNotNone(b["first_full_s"])
        self.assertAlmostEqual(a["first_full_s"], b["first_full_s"], delta=max(2, b["first_full_s"] * 0.01))
        for key in ("inlet_l", "waste_l", "membrane_l", "tank_l"):
            self.assertAlmostEqual(a[key], b[key], delta=max(0.001, abs(b[key]) * 0.001), msg=key)

    def test_discharge_counts_the_combined_drain_once_with_a_flush_branch(self):
        graph = {"nodes": [
            {"id": "feed", "component_id": "inlet", "params": {"p_in": 1, "tds_in": 300}},
            {"id": "split", "component_id": "tee", "params": {}},
            {"id": "ratio", "component_id": "ratio_valve", "params": {"q_rated": 1, "dp_rated": 1}},
            {"id": "flush", "component_id": "flush_kit", "params": {"q_rated": 1, "dp_rated": 1, "open_pct": 100}},
            {"id": "join", "component_id": "tee", "params": {}},
            {"id": "outlet", "component_id": "tee", "params": {}},
            {"id": "drain", "component_id": "drain_outlet", "params": {"q_rated": 1, "dp_rated": 1}},
            {"id": "ball", "component_id": "ball_valve", "params": {"open": False}},
            {"id": "tank", "component_id": "tank", "params": {}},
        ], "edges": [
            {"from_node": a, "from_port": ap, "to_node": b, "to_port": bp}
            for a, ap, b, bp in (("feed", "out", "split", "p1"),
                                  ("split", "p2", "ratio", "in"), ("split", "p3", "flush", "in"),
                                  ("ratio", "out", "join", "p1"), ("flush", "out", "join", "p2"),
                                  ("join", "p3", "outlet", "p1"), ("outlet", "p2", "drain", "in"),
                                  ("outlet", "p3", "ball", "in"), ("ball", "out", "tank", "in"))
        ]}
        result = self.completed(request(graph, 6, pressure_bar=1))
        flows = result["samples"][0]["flows_lmin"]
        self.assertAlmostEqual(flows["waste"], 0.8 ** 0.5, places=8)
        self.assertAlmostEqual(flows["flush"], flows["waste"] / 2, places=8)
        self.assertAlmostEqual(flows["waste"], flows["inlet"], places=8)
        self.assert_water_balance(result)

    def test_decimal_sampling_shares_timestamps_with_repeated_events(self):
        result = self.completed(request(circuit_graph(), 0.6, pressure_bar=2.25, contacts={"n9": False},
                                        events=[{**event(0.3, "n14", "open_pct", 0), "repeat_interval_s": 0.2}],
                                        sample_interval_s=0.1))
        self.assertEqual([(s["time_s"], s["phase"]) for s in result["samples"]],
                         [(0, None), (0.1, None), (0.2, None), (0.3, "before"), (0.3, "after"),
                          (0.4, None), (0.5, "before"), (0.5, "after"), (0.6, None)])

    def test_t12_inlet_receiving_backflow_does_not_set_flush_tds(self):
        graph = {"nodes": [
            {"id": "feed", "component_id": "inlet", "params": {"p_in": 1, "tds_in": 300}},
            {"id": "split", "component_id": "tee", "params": {}},
            {"id": "ball", "component_id": "ball_valve", "params": {}},
            {"id": "tank", "component_id": "tank", "params": {"tds_tank": 12}},
            {"id": "flush", "component_id": "flush_valve_2way", "params": {"open": True}},
            {"id": "drain", "component_id": "ratio_valve", "params": {"open_pct": 100}},
        ], "edges": [
            {"from_node": a, "from_port": ap, "to_node": b, "to_port": bp}
            for a, ap, b, bp in (("feed", "out", "split", "p1"), ("split", "p2", "ball", "in"),
                                  ("ball", "out", "tank", "in"), ("split", "p3", "flush", "in"),
                                  ("flush", "out", "drain", "in"))
        ]}
        result = self.completed(request(graph, 1, pressure_bar=1.5))
        for sample in result["samples"]:
            self.assertLess(sample["flows_lmin"]["inlet"], 0)
            self.assertGreater(sample["flows_lmin"]["flush"], 0)
            self.assertAlmostEqual(sample["flush_source_tds_ppm"]["flush"], 12, places=8)
        self.assert_water_balance(result)

    def test_inlet_boundary_tee_mixes_returning_tank_water_by_actual_flow(self):
        graph = {"nodes": [
            {"id": "feed", "component_id": "inlet", "params": {"p_in": 1.5, "tds_in": 300}},
            {"id": "tee", "component_id": "tee", "params": {}},
            {"id": "pipe", "component_id": "pipe", "params": {"length_m": 10, "inner_diameter_mm": 2}},
            {"id": "tank", "component_id": "tank", "params": {"p_now": 2, "tds_tank": 12}},
            {"id": "flush", "component_id": "flush_valve_2way", "params": {"open": True}},
            {"id": "tap", "component_id": "faucet", "params": {"open_pct": 100}},
        ], "edges": [
            {"from_node": a, "from_port": ap, "to_node": b, "to_port": bp}
            for a, ap, b, bp in (("feed", "out", "tee", "p1"), ("tee", "p2", "pipe", "in"),
                                  ("pipe", "out", "tank", "in"), ("tee", "p3", "flush", "in"),
                                  ("flush", "out", "tap", "in"))
        ]}
        result = self.completed(request(graph, 0.5, pressure_bar=2, tds_ppm=12))
        for sample in result["samples"]:
            flows = sample["flows_lmin"]
            self.assertGreater(flows["inlet"], 0)
            self.assertLess(flows["tank"], 0)
            expected = (flows["inlet"] * 300 - flows["tank"] * 12) / flows["flush"]
            self.assertAlmostEqual(sample["flush_source_tds_ppm"]["flush"], expected, places=6)
        self.assert_water_balance(result)

    def test_reverse_concentrate_channel_does_not_remove_salt(self):
        graph = {"nodes": [
            {"id": "tank", "component_id": "tank", "params": {}},
            {"id": "ro", "component_id": "ro_mem", "params": {"rejection": 97}},
            {"id": "tee", "component_id": "tee", "params": {}},
            {"id": "flush", "component_id": "flush_valve_2way", "params": {"open": True}},
            {"id": "tap", "component_id": "faucet", "params": {"open_pct": 100}},
        ], "edges": [
            {"from_node": a, "from_port": ap, "to_node": b, "to_port": bp}
            for a, ap, b, bp in (("ro", "conc", "tank", "in"), ("tee", "p1", "ro", "in"),
                                  ("tee", "p2", "flush", "in"), ("flush", "out", "tap", "in"))
        ]}
        result = self.completed(request(graph, 0.5, pressure_bar=2, tds_ppm=18))
        for sample in result["samples"]:
            self.assertLess(sample["component_flows_lmin"]["ro:chan"], -0.1)
            self.assertAlmostEqual(sample["flush_source_tds_ppm"]["flush"], 18, places=8)
        self.assert_water_balance(result)

    def test_t14_illegal_inputs_explain_failure(self):
        payload = request(circuit_graph(), 12, pressure_bar=2.2)
        repeat_id, invalid_port, invalid_tank, duplicate_event = [copy.deepcopy(payload) for _ in range(4)]
        repeat_id["graph"]["nodes"].append(copy.deepcopy(repeat_id["graph"]["nodes"][0]))
        invalid_port["graph"]["edges"][0]["from_port"] = "missing"
        invalid_tank["initial_state"]["capacity_l"] = 0
        duplicate_event["events"] = [event(2, "n14", "open_pct", 0), event(2, "n14", "open_pct", 100)]
        for index, entry in enumerate((repeat_id, invalid_port, invalid_tank, duplicate_event)):
            with self.subTest(index=index):
                result = simulate(entry, LIB)
                self.assertEqual(result["status"], "stopped")
                self.assertFalse(result["ok"])
                self.assertEqual(result["diagnostics"][0]["code"], "invalid_input")
                self.assertTrue(result["diagnostics"][0]["message"])
                self.assertEqual(result["samples"], [])
                json.dumps(result, allow_nan=False)

    def test_t14_nonconvergence_oscillation_and_rated_pressure_stop(self):
        conflict = {"nodes": [{"id": "inlet", "component_id": "inlet", "params": {"p_in": 2.5}},
                              {"id": "tank", "component_id": "tank", "params": {}}],
                    "edges": [{"from_node": "inlet", "from_port": "out", "to_node": "tank", "to_port": "in"}]}
        oscillation = circuit_graph()
        params(oscillation, "n9").update(p_on=2.1, p_off=2.2)
        params(oscillation, "n11").update(dp_rated=2.0, q_rated=0.4)
        cases = [(request(conflict, 15, pressure_bar=2.0), "hydraulic_failure"),
                 (request(oscillation, 15, pressure_bar=2.05, contacts={"n9": True}), "control_oscillation"),
                 (request(circuit_graph(), 25, pressure_bar=2.25, capacity_l=0.8, rated_bar=2.3,
                          contacts={"n9": True}), "tank_pressure_limit")]
        for payload, code in cases:
            with self.subTest(code=code):
                result = simulate(payload, LIB)
                self.assertEqual(result["status"], "stopped", result["diagnostics"])
                self.assertFalse(result["ok"])
                self.assertIn(code, [diagnostic["code"] for diagnostic in result["diagnostics"]])
                self.assertLess(result["elapsed_s"], payload["duration_s"])
                self.assertIsNone(result["totals"]["first_full_s"])
                if code == "tank_pressure_limit":
                    self.assertAlmostEqual(result["samples"][-1]["tank_pressure_bar"], 2.3, delta=0.001)
                json.dumps(result, allow_nan=False)

    def test_t15_real_pipe_length_and_elevation_change_tank_flow(self):
        schematic = circuit_graph()
        assembly = copy.deepcopy(schematic)
        assembly["edges"] = []
        for index, edge in enumerate(schematic["edges"]):
            if edge["from_port"].startswith("e") or edge["to_port"].startswith("e"):
                assembly["edges"].append(edge.copy())
                continue
            tank_tube = edge["to_node"] == "n12"
            tube_id = f"assembly-tube-{index}"
            assembly["nodes"].append({"id": tube_id, "component_id": "pipe", "params": {
                "length_m": 3.0 if tank_tube else 0.05, "inner_diameter_mm": 4.3,
                "elevation_change_mm": 700 if tank_tube else 0, "assembly_route": True}})
            assembly["edges"].extend(({**edge, "to_node": tube_id, "to_port": "in"},
                                      {**edge, "from_node": tube_id, "from_port": "out"}))
        a = self.completed(request(schematic, 3, pressure_bar=1.9, mode="schematic"))
        b = self.completed(request(assembly, 3, pressure_bar=1.9, mode="assembly"))
        self.assertEqual(a["mode"], "schematic")
        self.assertEqual(b["mode"], "assembly")
        self.assertNotEqual(a["input_fingerprint"], b["input_fingerprint"])
        self.assertGreater(a["samples"][0]["flows_lmin"]["tank"], b["samples"][0]["flows_lmin"]["tank"])
        missing_routes = simulate(request(schematic, 3, pressure_bar=1.9, mode="assembly"), LIB)
        self.assertEqual(missing_routes["status"], "stopped")
        self.assertEqual(missing_routes["diagnostics"][0]["code"], "invalid_input")

    def test_cancelling_preserves_valid_partial_results(self):
        payload = request(circuit_graph(), 300, volume_l=0)
        original = copy.deepcopy(payload)
        attempts = 0

        def cancelled():
            nonlocal attempts
            attempts += 1
            return attempts >= 40

        result = simulate(payload, LIB, cancelled)
        self.assertEqual(payload, original)
        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(result["diagnostics"][0]["code"], "cancelled")
        self.assertGreater(result["elapsed_s"], 0)
        self.assertLess(result["elapsed_s"], payload["duration_s"])
        self.assertEqual(result["samples"][-1]["time_s"], result["elapsed_s"])
        self.assert_water_balance(result)
        json.dumps(result, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
