"""Dynamic water-quality acceptance against wired RO and real flush topologies."""

from copy import deepcopy
import json
import unittest

from test_dynamic import event, params, request
from test_circuit import LIB, circuit_graph
from test_hydraulic_models import add_assembly_tubes, part
from test_pure_flush import pure_flush_graph

from dynamics import simulate


def quality_request(payload, **settings):
    payload['quality'] = {'enabled': True, 'initial_fill': 'full', 'idle_s': 0,
                          'initial_feed_tds_ppm': 300, 'initial_product_tds_ppm': 80,
                          'feed_volume_l': .20, 'product_volume_l': .03,
                          'schematic_pipe_volume_l': .008, 'diffusion_lps': 0,
                          'first_cup_l': .10, 'target_tds_ppm': 50, 'faucet_id': 'n14', **settings}
    return payload


def flush_and_draw(max_step_s):
    graph = pure_flush_graph(冲洗阀开=False)
    events = [event(2, 'n24', 'open', True), event(4, 'n14', 'open_pct', 100),
              event(13, 'n24', 'open', False), event(20, 'n14', 'open_pct', 0)]
    return quality_request(request(graph, 24, pressure_bar=2.3, tds_ppm=12,
                                   contacts={'n9': False}, events=events, max_step_s=max_step_s,
                                   sample_interval_s=4))


def reverse_membrane_graph():
    nodes = [part('feed', 'inlet', p_in=1.1, tds_in=700), part('membrane', 'ro_mem'),
             part('waste', 'ratio_valve', q_rated=.03), part('split', 'tee'),
             part('tank', 'tank', p_pre=.4, p_now=2.7), part('n14', 'faucet', open_pct=10)]
    edges = [('feed', 'out', 'membrane', 'in'), ('membrane', 'conc', 'waste', 'in'),
             ('membrane', 'perm', 'split', 'p1'), ('split', 'p2', 'tank', 'in'), ('split', 'p3', 'n14', 'in')]
    return {'nodes': nodes, 'edges': [{'from_node': source, 'from_port': start, 'to_node': target, 'to_port': end}
                                     for source, start, target, end in edges]}


class QualityIntegrationTests(unittest.TestCase):
    def completed(self, payload):
        before = deepcopy(payload)
        result = simulate(payload, LIB)
        self.assertEqual(payload, before, 'API should preserve the submitted scenario')
        self.assertTrue(result['ok'], result['diagnostics'])
        self.assertEqual(result['status'], 'completed')
        self.assertAlmostEqual(result['samples'][-1]['time_s'], payload['duration_s'])
        json.dumps(result, allow_nan=False)
        return result

    def quality_sample(self, result, timestamp, phase=None):
        sample = next(row for row in result['samples'] if row['time_s'] == timestamp and row['phase'] == phase)
        return sample, sample['quality']

    def assert_quality_balance(self, result):
        quality = result['quality']
        ledger = quality['ledger']
        water_error = (ledger['initial_storage_l'] + ledger['inlet_l'] - ledger['return_l'] -
                       ledger['faucet_l'] - ledger['waste_l'] - ledger['final_storage_l'])
        salt_error = (ledger['initial_solute_mg'] + ledger['inlet_solute_mg'] - ledger['return_solute_mg'] -
                      ledger['faucet_solute_mg'] - ledger['waste_solute_mg'] - ledger['final_solute_mg'])
        self.assertAlmostEqual(quality['water_balance_error_l'], water_error, delta=1e-9)
        self.assertAlmostEqual(quality['solute_balance_error_mg'], salt_error, delta=1e-7)
        self.assertLess(abs(water_error), .001)
        self.assertLess(abs(salt_error), .03)

    def test_legacy_dynamic_result_is_unchanged_without_quality_opt_in(self):
        payload = request(circuit_graph(p_now=2.3), 6, pressure_bar=2.3, tds_ppm=12,
                          events=[event(2, 'n14', 'open_pct', 100)], contacts={'n9': False})
        implicit = self.completed(payload)
        disabled = self.completed({**payload, 'quality': {'enabled': False}})
        for result in (implicit, disabled):
            self.assertNotIn('quality', result)
            self.assertTrue(all('quality' not in row for row in result['samples']))
        self.assertEqual({key: value for key, value in implicit.items() if key != 'input_fingerprint'},
                         {key: value for key, value in disabled.items() if key != 'input_fingerprint'})

    def test_idle_diffusion_changes_retained_tds_with_no_flow(self):
        def scenario(idle):
            payload = quality_request(request(circuit_graph(), 6, pressure_bar=2.65, tds_ppm=12),
                                      initial_product_tds_ppm=12, idle_s=idle, diffusion_lps=.00002)
            return self.completed(payload)

        elapsed = scenario(0)
        parked = scenario(3600)
        idle = parked['samples'][0]
        self.assertGreater(idle['quality']['permeate_tds_ppm'], elapsed['samples'][0]['quality']['permeate_tds_ppm'])
        self.assertLess(idle['quality']['feed_tds_ppm'], elapsed['samples'][0]['quality']['feed_tds_ppm'])
        self.assertEqual(idle['quality']['faucet_flow_lmin'], 0)
        self.assertIsNone(idle['quality']['faucet_tds_ppm'])
        self.assertIsNone(idle['quality']['flush_tds_ppm'])
        self.assertEqual(parked['quality']['first_cup_collected_l'], 0)
        self.assert_quality_balance(parked)

    def test_zero_tds_is_a_known_retained_concentration(self):
        payload = quality_request(request(circuit_graph(), 2, pressure_bar=2.65, tds_ppm=12),
                                  initial_product_tds_ppm=0)
        result = self.completed(payload)
        self.assertEqual(result['samples'][0]['quality']['permeate_tds_ppm'], 0)
        self.assert_quality_balance(result)

    def test_pure_water_flush_overlaps_draw_and_closes_both_balances(self):
        result = self.completed(flush_and_draw(1))
        idle, idle_quality = self.quality_sample(result, 0)
        during, quality = self.quality_sample(result, 4, 'after')
        self.assertEqual(idle['flows_lmin']['faucet'], 0)
        self.assertIsNone(idle_quality['faucet_tds_ppm'])
        for flow in ('faucet', 'flush', 'waste'):
            self.assertGreater(during['flows_lmin'][flow], .01)
        self.assertGreater(quality['faucet_flow_lmin'], .01)
        self.assertGreaterEqual(quality['faucet_tds_ppm'], 0)
        self.assertGreaterEqual(quality['flush_tds_ppm'], 0)
        totals = result['quality']
        self.assertTrue(totals['first_cup_complete'])
        self.assertAlmostEqual(totals['first_cup_collected_l'], .10, delta=.001)
        self.assertGreater(totals['first_cup_avg_tds_ppm'], 0)
        self.assertGreaterEqual(totals['first_cup_peak_tds_ppm'], totals['first_cup_avg_tds_ppm'])
        self.assertGreater(totals['flush_l'], 0)
        self.assertGreaterEqual(totals['flush_start_tds_ppm'], 0)
        self.assertGreaterEqual(totals['flush_end_tds_ppm'], 0)
        self.assertIsNotNone(totals['time_to_target_s'])
        self.assertGreaterEqual(totals['time_to_target_s'], 0)
        self.assertLessEqual(totals['time_to_target_s'], 20)
        self.assertGreaterEqual(totals['draw_to_target_l'], 0)
        self.assertGreaterEqual(totals['drain_to_target_l'], 0)
        self.assertGreater(totals['ledger']['faucet_solute_mg'], 0)
        self.assertGreater(totals['ledger']['waste_solute_mg'], 0)
        self.assert_quality_balance(result)

    def test_unknown_retained_product_is_not_reported_as_a_measured_first_cup(self):
        payload = quality_request(request(circuit_graph(), 9, pressure_bar=2.65, tds_ppm=12,
                                          events=[event(2, 'n14', 'open_pct', 100)]),
                                  initial_product_tds_ppm=None, first_cup_l=.01, schematic_pipe_volume_l=.04)
        result = self.completed(payload)
        sample, quality = self.quality_sample(result, 2, 'after')
        self.assertGreater(sample['flows_lmin']['faucet'], 0)
        self.assertIsNone(quality['faucet_tds_ppm'])
        self.assertGreaterEqual(result['quality']['first_cup_collected_l'], .01 - 1e-7)
        self.assertIsNone(result['quality']['first_cup_avg_tds_ppm'])

    def test_empty_assembly_primes_during_charge_and_can_deliver_known_water(self):
        graph = circuit_graph()
        params(graph, 'n12')['capacity_l'] = 1.5
        graph = add_assembly_tubes(graph)
        payload = quality_request(request(graph, 45, mode='assembly', volume_l=0, sample_interval_s=1,
                                          events=[event(30, 'n14', 'open_pct', 100)]),
                                  initial_fill='empty', first_cup_l=.06)
        result = self.completed(payload)
        initial = result['samples'][0]
        self.assertEqual(initial['quality']['product_volume_l'], 0)
        self.assertEqual(initial['tank_volume_l'], 0)
        self.assertTrue(any(row['quality']['product_volume_l'] > 0 for row in result['samples'][1:]))
        self.assertTrue(any(row['tank_volume_l'] > 0 for row in result['samples'][1:]))
        self.assertTrue(any(row['quality']['faucet_tds_ppm'] is not None and row['quality']['faucet_flow_lmin'] > 0
                            for row in result['samples'] if row['time_s'] > 30))
        self.assert_quality_balance(result)

    def test_reverse_permeate_uses_actual_donor_and_keeps_sink_tds_out_of_product(self):
        graph = reverse_membrane_graph()
        payload = quality_request(request(graph, 12, pressure_bar=2.7, tds_ppm=12, max_step_s=.5),
                                  initial_product_tds_ppm=40, initial_feed_tds_ppm=300)
        result = self.completed(payload)
        first, last = result['samples'][0], result['samples'][-1]
        for row in (first, last):
            self.assertLess(row['flows_lmin']['membrane'], -.01)
            self.assertLess(row['flows_lmin']['inlet'], -.01)
        self.assertLess(last['quality']['feed_tds_ppm'], first['quality']['feed_tds_ppm'])
        self.assertLessEqual(last['quality']['permeate_tds_ppm'], 40 + 1e-8)
        self.assertGreater(result['quality']['ledger']['return_solute_mg'], 0)
        self.assert_quality_balance(result)

    def test_halving_hydraulic_step_converges_cup_observations_and_flush_volume(self):
        coarse = self.completed(flush_and_draw(2))['quality']
        fine = self.completed(flush_and_draw(1))['quality']
        for result in (coarse, fine):
            self.assertTrue(result['first_cup_complete'])
            self.assertIsNotNone(result['first_cup_avg_tds_ppm'])
            self.assertGreater(result['flush_l'], 0)
        self.assertAlmostEqual(coarse['first_cup_avg_tds_ppm'], fine['first_cup_avg_tds_ppm'], delta=2)
        self.assertAlmostEqual(coarse['first_cup_peak_tds_ppm'], fine['first_cup_peak_tds_ppm'], delta=2)
        self.assertAlmostEqual(coarse['flush_l'], fine['flush_l'], delta=.001)
        self.assertAlmostEqual(coarse['time_to_target_s'], fine['time_to_target_s'], delta=2)


if __name__ == '__main__':
    unittest.main()
