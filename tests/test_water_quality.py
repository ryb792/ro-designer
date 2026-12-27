"""Analytical transport checks independent of the hydraulic solver."""

import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from tank_physics import TankState
from water_quality import Frame, Link, TANK, transfer


def line(tds):
    return Frame({"inlet": Link("source", "pipe", 60, meter="inlet"),
                  "faucet": Link("pipe", "outlet", 60, meter="faucet", component="tap")},
                 {"source": tds})


class TransportAnalyticalTests(unittest.TestCase):
    def test_empty_pipe_primes_before_delivering_any_water(self):
        frame = line(20)
        tank = TankState(0, 0)
        first = transfer({"pipe": 1}, {"pipe": (0, 0)}, tank, frame, 0.3)
        self.assertEqual(first.volumes["faucet"], 0)
        self.assertAlmostEqual(first.cells["pipe"][0], 0.3)
        second = transfer({"pipe": 1}, first.cells, tank, frame, 1.2)
        self.assertAlmostEqual(second.volumes["faucet"], 0.5)
        self.assertAlmostEqual(second.salts["faucet"], 10)
        self.assertAlmostEqual(second.cells["pipe"][1], 20)
        self.assertAlmostEqual(first.salts["inlet"] + second.salts["inlet"],
                               second.salts["faucet"] + second.cells["pipe"][1])

    def test_full_pipe_washout_matches_constant_flow_solution(self):
        frame = line(20)
        tank = TankState(0, 0)
        cells = {"pipe": (1, 100)}
        one = transfer({"pipe": 1}, cells, tank, frame, 2)
        two = transfer({"pipe": 1}, cells, tank, frame, 1)
        two = transfer({"pipe": 1}, two.cells, tank, frame, 1)
        expected = 20 + 80 * math.exp(-2)
        self.assertAlmostEqual(one.cells["pipe"][1], expected)
        self.assertAlmostEqual(two.cells["pipe"][1], expected)
        self.assertAlmostEqual(one.salts["faucet"], 100 + 40 - expected)

    def test_reverse_flow_uses_tank_content_instead_of_nominal_source(self):
        tank = TankState.from_tds(2, 12)
        frame = Frame({"inlet": Link("source", "pipe", -60, meter="inlet"),
                       "tank": Link("pipe", TANK, -60, transmission=0.03)}, {"source": 700})
        run = transfer({"pipe": 1}, {"pipe": (1, 100)}, tank, frame, 1)
        self.assertAlmostEqual(run.tank.tds, 12)
        self.assertAlmostEqual(run.tank_out_mg, 12)
        self.assertAlmostEqual(run.cells["pipe"][1], 12 + 88 * math.exp(-1))
        self.assertAlmostEqual(run.salts["return"] + run.cells["pipe"][1], 112)
        self.assertEqual(run.salts["inlet"], 0)

    def test_tank_charge_and_membrane_rejection_share_conserved_solute(self):
        frame = Frame({"inlet": Link("source", "feed", 60, meter="inlet"),
                       "perm": Link("feed", TANK, 15, transmission=0.03, meter="membrane"),
                       "waste": Link("feed", "drain", 45, meter="waste")}, {"source": 300})
        run = transfer({"feed": 1}, {"feed": (1, 300)}, TankState(0, 0), frame, 2)
        self.assertAlmostEqual(run.tank.volume_l, 0.5)
        self.assertGreater(run.cells["feed"][1], 300)
        self.assertAlmostEqual(run.tank.salt_mg / run.salts["waste"], 0.01)
        self.assertAlmostEqual(run.salts["waste"] + run.cells["feed"][1] + run.tank.salt_mg, 900)

    def test_unknown_tds_propagates_without_losing_water(self):
        run = transfer({"pipe": 1}, {"pipe": (1, 100)}, TankState(0, 0), line(None), 1)
        self.assertEqual(run.volumes["faucet"], 1)
        self.assertIsNone(run.cells["pipe"][1])
        self.assertIsNone(run.salts["faucet"])

    def test_serial_pipe_cells_displace_water_at_the_actual_exit_end(self):
        cells = {"a": (1, 10), "b": (1, 50), "c": (1, 100)}
        caps = dict.fromkeys(cells, 1)
        tank = TankState(0, 0)
        # A brief draw from each end of a pipe with a concentration gradient.
        # Water next to the exit arrives before the rest of the inventory.
        for direction in (1, -1):
            with self.subTest(direction=direction):
                inlet_end, faucet_end = ("a", "c") if direction == 1 else ("c", "a")
                links = {"in": Link("source", inlet_end, 60, meter="inlet"),
                         "ab": Link("a", "b", direction * 60),
                         "bc": Link("b", "c", direction * 60),
                         "out": Link(faucet_end, "outlet", 60, meter="faucet")}
                wr = transfer(caps, cells, tank, Frame(links, {"source": 20}), 0.01)
                tds = wr.salts["faucet"] / wr.volumes["faucet"]
                if direction == 1:
                    self.assertGreater(tds, 99)
                else:
                    self.assertLess(tds, 11)
                self.assertAlmostEqual(sum(v for v, _ in wr.cells.values()) + wr.volumes["faucet"],
                                       3 + wr.volumes["inlet"])
                self.assertAlmostEqual(sum(s for _, s in wr.cells.values()) + wr.salts["faucet"],
                                       160 + wr.salts["inlet"])


if __name__ == "__main__":
    unittest.main()
