"""Synthetic fixtures used to verify measurement calibration software."""

from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

import calibration
import solver
from test_circuit import LIB, circuit_graph


def param(graph, component_id):
    return next(node['params'] for node in graph['nodes'] if node['component_id'] == component_id)


def observation(identifier, pressure, tds, *, usage='calibration'):
    test_system = circuit_graph(p_in=pressure)
    param(test_system, 'inlet')['tds_in'] = tds
    param(test_system, 'ro_mem').update(gpd=92, rejection=95)
    truth = solver.solve(test_system, LIB)['summary']
    return {'id': identifier, 'name': identifier, 'use': usage, 'source': 'solver fixture for unit testing',
            'feed_pressure_bar': pressure, 'feed_tds_ppm': tds, 'tank_pressure_bar': 2.2,
            'permeate_lmin': float(truth['perm_flow_lmin']), 'permeate_tds_ppm': float(truth['perm_tds_ppm'])}


class CalibrationTests(unittest.TestCase):
    def evaluate(self, graph, rows, action='compare'):
        payload = {'graph': graph, 'measurements': rows, 'action': action}
        original = deepcopy(payload)
        output = calibration.evaluate(payload, LIB)
        self.assertEqual(payload, original)
        json.dumps(output, allow_nan=False)
        return output

    def test_empty_and_validation_only_are_uncalibrated(self):
        graph = circuit_graph()
        result = self.evaluate(graph, [])
        self.assertEqual(result['status'], 'uncalibrated')
        self.assertFalse(result['comparisons'])
        result = self.evaluate(graph, [observation('verify', 2.7, 400, usage='validation')], 'fit')
        self.assertFalse(result['patches'])
        self.assertEqual(result['validation_ids'], ['verify'])
        self.assertTrue(result['comparisons'][0]['metrics']['permeate_lmin']['predicted'] > 0)

    def test_bounded_ro_fit_recovers_synthetic_reference_and_excludes_validation(self):
        graph = circuit_graph()
        rows = [observation('one', 2.0, 350), observation('two', 2.6, 500), observation('three', 3.1, 700),
                observation('verify', 2.8, 600, usage='validation')]
        result = self.evaluate(graph, rows, 'fit')
        self.assertEqual(result['status'], 'candidate', result['diagnostics'])
        fitted, = result['patches']
        self.assertEqual(fitted['component_id'], 'n7')
        self.assertAlmostEqual(fitted['params']['gpd'], 92, delta=0.6)
        self.assertAlmostEqual(fitted['params']['rejection'], 95, delta=0.1)
        self.assertEqual(fitted['source_ids'], ['one', 'three', 'two'])
        self.assertLess(result['comparisons'][-1]['metrics']['permeate_lmin']['relative_error_pct'], 1)
        rows[-1]['permeate_lmin'] = 10
        new_result = self.evaluate(graph, rows, 'fit')
        self.assertEqual(result['patches'], new_result['patches'])
        self.assertGreater(new_result['comparisons'][-1]['metrics']['permeate_lmin']['absolute_error'], 5)

    def test_device_medians_keep_pressure_hysteresis_and_detect_outliers(self):
        rows = [{'id': 'a', 'tank_capacity_l': 7.0, 'tank_precharge_bar': .42, 'high_cutout_bar': 2.5,
                 'high_restart_bar': 2.1, 'low_cutout_bar': .4, 'low_restart_bar': .7},
                {'id': 'b', 'tank_capacity_l': 7.1, 'high_cutout_bar': 2, 'high_restart_bar': 2.7},
                {'id': 'c', 'tank_capacity_l': 40.0, 'tank_rated_bar': 9},
                {'id': 'v', 'use': 'validation', 'tank_capacity_l': 99}]
        result = self.evaluate(circuit_graph(), rows, 'fit')
        changes = {entry['component_id']: entry['params'] for entry in result['patches']}
        self.assertEqual(changes['n12'], {'capacity_l': 7.1, 'p_pre': .42, 'rated_bar': 9})
        self.assertEqual(changes['n5'], {'p_off': .4, 'p_on': .7})
        self.assertEqual(changes['n9'], {'p_off': 2.5, 'p_on': 2.1})
        self.assertTrue(any('离群值' in text for text in result['diagnostics']))
        self.assertTrue(any('压力顺序异常' in text for text in result['diagnostics']))

    def test_missing_conditions_and_zero_denominator_are_reported(self):
        result = self.evaluate(circuit_graph(), [{'id': 'a', 'permeate_lmin': 1, 'tank_precharge_bar': 0}])
        metrics = result['comparisons'][0]['metrics']
        self.assertIsNone(metrics['permeate_lmin']['predicted'])
        self.assertIsNone(metrics['tank_precharge_bar']['relative_error_pct'])
        self.assertGreater(metrics['tank_precharge_bar']['absolute_error'], 0)
        self.assertTrue(result['diagnostics'])

    def test_underidentified_and_unphysical_parameter_patches_are_rejected(self):
        graph = circuit_graph()
        limit = param(graph, 'tank')
        limit['rated_bar'] = 0.8
        rows = [dict(observation('a', 2.3, 400), tank_precharge_bar=1.5)]
        result = self.evaluate(graph, rows, 'fit')
        self.assertFalse(result['patches'])
        self.assertTrue(any('额定表压' in text for text in result['diagnostics']))
        result = self.evaluate(circuit_graph(), [observation('only', 2.3, 400)], 'fit')
        self.assertFalse(result['patches'])
        self.assertTrue(any('至少需要两组' in text for text in result['diagnostics']))

    def test_real_dynamic_solver_compares_fill_and_draw_without_measured_condition_leakage(self):
        graph = circuit_graph()
        param(graph, 'tank')['capacity_l'] = 1.5
        base = {'id': 'dynamics', 'use': 'validation', 'feed_pressure_bar': 2.5, 'feed_tds_ppm': 300,
                'tank_pressure_bar': 2.7, 'faucet_open_pct': 100, 'fill_time_s': 500,
                'draw_time_s': 12, 'usable_l': .2}
        result = self.evaluate(graph, [base])
        metrics = result['comparisons'][0]['metrics']
        for key in ('fill_time_s', 'draw_time_s', 'usable_l'):
            self.assertGreater(metrics[key]['predicted'], 0, result['diagnostics'])
            self.assertIsNotNone(metrics[key]['absolute_error'])

    def test_draw_prediction_requires_pressure_trigger_and_excludes_shared_supply_volume(self):
        response = {'events': [{'kind': 'pump_start', 'component_id': 'pump', 'time_s': 10}], 'samples': [
            {'time_s': 0, 'tank_volume_l': 1, 'flows_lmin': {'inlet': 0, 'waste': 0, 'membrane': 0}},
            {'time_s': 10, 'phase': 'before', 'tank_volume_l': .8,
             'flows_lmin': {'inlet': 0, 'waste': 0, 'membrane': 0}},
        ]}
        self.assertEqual(calibration._draw_predictions(response, 'pump', 'high'), {})
        response['events'].insert(0, {'kind': 'contact_change', 'component_id': 'high', 'time_s': 8,
                                      'after': {'contact': True}})
        metrics = calibration._draw_predictions(response, 'pump', 'high')
        self.assertEqual(metrics['draw_time_s'][0], 10)
        self.assertAlmostEqual(metrics['usable_l'][0], .2)
        response['samples'][0]['flows_lmin']['inlet'] = 0.3
        self.assertNotIn('usable_l', calibration._draw_predictions(response, 'pump', 'high'))


if __name__ == '__main__':
    unittest.main()
