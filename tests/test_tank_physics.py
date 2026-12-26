import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from tank_physics import LITERS_PER_US_GALLON, TankModel, TankState, advance_tank, tank_rate


class TankPhysicsTests(unittest.TestCase):
    def setUp(self):
        self.model = TankModel(3.2 * LITERS_PER_US_GALLON, 0.4)

    def test_t01_boyle_gauge_pressure_round_trips(self):
        for pressure, expected in ((0.4, 0), (2.0, 6.432), (2.5, 7.241)):
            with self.subTest(pressure=pressure):
                volume = self.model.volume(pressure)
                self.assertAlmostEqual(volume, expected, delta=0.01)
                self.assertAlmostEqual(self.model.pressure(volume), pressure, places=10)
        for volume in (0.0, 1e-7, 4.5, 10.0):
            self.assertAlmostEqual(self.model.volume(self.model.pressure(volume)), volume, places=10)
        rated = TankModel(self.model.capacity_l, 0.4, rated_bar=2.5)
        self.assertAlmostEqual(rated.pressure(rated.max_volume_l), 2.5)
        self.assertLess(self.model.max_volume_l, self.model.capacity_l)

    def test_t01_rejects_invalid_parameters_and_initial_conditions(self):
        for kwargs in ({"capacity_l": 0, "precharge_bar": 0.4},
                       {"capacity_l": 12, "precharge_bar": -0.4},
                       {"capacity_l": 12, "precharge_bar": 0.4, "ambient_bar": 0},
                       {"capacity_l": 12, "precharge_bar": 0.4, "rated_bar": 0.3}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                TankModel(**kwargs)
        for volume in (-0.001, self.model.capacity_l, True, math.nan, math.inf):
            with self.subTest(volume=volume), self.assertRaises(ValueError):
                self.model.pressure(volume)
        for pressure in (0.3, True, math.inf, math.nan):
            with self.subTest(pressure=pressure), self.assertRaises(ValueError):
                self.model.volume(pressure)

    def test_t02_constant_flow_first_charge_and_recharge(self):
        target_volume = self.model.volume(2.5)
        for start_pressure, minutes_expected in ((0.4, 28.96), (2.0, 3.23)):
            start_volume = self.model.volume(start_pressure)
            state = TankState.from_tds(start_volume, 12)
            rate = tank_rate(state, 0.25, 12)
            time_s = 0.0
            while target_volume - state.volume_l > 1e-12:
                step = min(5.0, (target_volume - state.volume_l) / rate.volume_lps)
                state = advance_tank(state, step, rate, rate)
                time_s += step
            with self.subTest(start_pressure=start_pressure):
                self.assertAlmostEqual(time_s / 60, minutes_expected, delta=minutes_expected / 100)
                self.assertAlmostEqual(self.model.pressure(state.volume_l), 2.5, places=10)
                self.assertAlmostEqual(state.tds, 12, places=10)

    def test_t11_mixing_then_draining_conserves_dissolved_salt(self):
        empty = TankState.from_tds(0, None)
        self.assertIsNone(empty.tds)
        rate = tank_rate(empty, 2, 10)
        first = advance_tank(empty, 60, rate, rate)
        self.assertEqual(first, TankState(2, 20))
        rate = tank_rate(first, 1, 40)
        mixed = advance_tank(first, 60, rate, rate)
        self.assertEqual(mixed, TankState(3, 60))
        self.assertEqual(mixed.tds, 20)
        start_rate = tank_rate(mixed, -1)
        predictor = advance_tank(mixed, 60, start_rate)
        end_rate = tank_rate(predictor, -2)
        drained = advance_tank(mixed, 60, start_rate, end_rate)
        self.assertEqual(drained, TankState(1.5, 30))
        self.assertEqual(drained.tds, mixed.tds)
        left_limit = tank_rate(empty, -2, empty_outlet_tds_ppm=drained.tds)
        self.assertEqual(advance_tank(drained, 45, end_rate, left_limit), empty)

    def test_t11_unknown_tds_is_retained_until_empty(self):
        known = TankState.from_tds(1, 0.0)
        mixed = advance_tank(known, 60, tank_rate(known, 1, None))
        self.assertEqual(mixed, TankState(2, None))
        mixed_again = advance_tank(mixed, 60, tank_rate(mixed, 1, 20))
        self.assertEqual(mixed_again, TankState(3, None))
        drained = advance_tank(mixed_again, 180, tank_rate(mixed_again, -1))
        self.assertEqual(drained, TankState.from_tds(0, None))
        filled = advance_tank(drained, 60, tank_rate(drained, 1, 5))
        self.assertEqual(filled.tds, 5)

    def test_empty_event_tolerance_never_accepts_a_water_deficit(self):
        state = TankState.from_tds(1, 10)
        rate = tank_rate(state, -1)
        with self.assertRaises(ValueError):
            advance_tank(state, 60.001, rate, empty_tolerance_l=1e-10)
        exact_event = advance_tank(state, 60 + 5e-12, rate, empty_tolerance_l=1e-10)
        self.assertEqual(exact_event, TankState.from_tds(0, None))


if __name__ == "__main__":
    unittest.main()
