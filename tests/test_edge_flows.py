"""Resolve signed schematic connection flows from hydraulic conservation."""

import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

import dynamics
import solver
from test_circuit import LIB
from test_dynamic import event, request
from test_hydraulic_models import add_assembly_tubes, part


def connect(source, source_port, target, target_port):
    return {'from_node': source, 'from_port': source_port, 'to_node': target, 'to_port': target_port}


def key(edge):
    return json.dumps([edge[name] for name in ('from_node', 'from_port', 'to_node', 'to_port')],
                      ensure_ascii=False, separators=(',', ':'))


class EdgeFlowTests(unittest.TestCase):
    def test_ideal_and_measured_tee_continuity_preserve_closed_branch(self):
        feed = connect('进水', 'out', 'tee', 'p1')
        active = connect('tee', 'p2', 'tap', 'in')
        closed = connect('tee', 'p3', 'shut', 'in')
        for params in ({}, {'loss_curve': [[0, 0], [1, .04], [2, .16]]}):
            with self.subTest(tee=params):
                graph = {'nodes': [part('进水', 'inlet', p_in=2.5), part('tee', 'tee', **params),
                                    part('tap', 'faucet', open_pct=100), part('shut', 'faucet', open_pct=0)],
                         'edges': [feed, active, closed]}
                result = solver.solve(graph, LIB)
                self.assertTrue(result['ok'], result)
                flows = result['edge_flows_lmin']
                self.assertEqual(set(flows), {key(feed), key(active), key(closed)})
                self.assertGreater(flows[key(active)], 0)
                self.assertEqual(flows[key(closed)], 0)
                self.assertAlmostEqual(flows[key(feed)], flows[key(active)], places=6)

    def test_membrane_permeate_and_concentrate_keep_distinct_flows(self):
        feed = connect('feed', 'out', 'membrane', 'in')
        product = connect('membrane', 'perm', 'tap', 'in')
        waste = connect('membrane', 'conc', 'reject', 'in')
        graph = {'nodes': [part('feed', 'inlet', p_in=4.6), part('membrane', 'ro_mem'),
                            part('tap', 'faucet', open_pct=100), part('reject', 'ratio_valve')],
                 'edges': [feed, product, waste]}
        result = solver.solve(graph, LIB)
        self.assertTrue(result['ok'], result)
        flows = result['edge_flows_lmin']
        self.assertGreater(flows[key(product)], 0)
        self.assertGreater(flows[key(waste)], 0)
        self.assertNotAlmostEqual(flows[key(product)], flows[key(waste)], places=3)
        self.assertAlmostEqual(flows[key(feed)], flows[key(product)] + flows[key(waste)], places=6)

    def test_parallel_ideal_paths_omit_unresolved_split_but_keep_cut_flows(self):
        feed = connect('feed', 'out', 'first', 'p1')
        parallel_a = connect('first', 'p2', 'second', 'p1')
        parallel_b = connect('first', 'p3', 'second', 'p2')
        output = connect('second', 'p3', 'tap', 'in')
        graph = {'nodes': [part('feed', 'inlet', p_in=2.5), part('first', 'tee'), part('second', 'tee'),
                            part('tap', 'faucet', open_pct=100)],
                 'edges': [feed, parallel_a, parallel_b, output]}
        result = solver.solve(graph, LIB)
        self.assertTrue(result['ok'], result)
        flows = result['edge_flows_lmin']
        self.assertEqual(set(flows), {key(feed), key(output)})
        self.assertGreater(flows[key(output)], 0)
        self.assertAlmostEqual(flows[key(feed)], flows[key(output)], places=7)

    def test_individual_equal_pressure_sources_are_ambiguous(self):
        first = connect('feed1', 'out', 'tee', 'p1')
        second = connect('feed2', 'out', 'tee', 'p2')
        output = connect('tee', 'p3', 'tap', 'in')
        graph = {'nodes': [part('feed1', 'inlet', p_in=2.5), part('feed2', 'inlet', p_in=2.5),
                            part('tee', 'tee'), part('tap', 'faucet', open_pct=100)],
                 'edges': [first, second, output]}
        result = solver.solve(graph, LIB)
        self.assertTrue(result['ok'], result)
        self.assertEqual(set(result['edge_flows_lmin']), {key(output)})
        self.assertGreater(result['edge_flows_lmin'][key(output)], 0)

    def test_dynamic_draw_switches_flow_sign_by_port_and_preserves_old_response(self):
        tank_edge = connect('tee', 'p1', 'tank', 'in')
        tap_edge = connect('tee', 'p2', 'tap', 'in')
        graph = {'nodes': [part('tank', 'tank'), part('tee', 'tee'), part('tap', 'faucet', open_pct=0)],
                 'edges': [tank_edge, tap_edge]}
        payload = request(graph, 5, pressure_bar=2.2, events=[event(2, 'tap', 'open_pct', 100),
                                                           event(4, 'tap', 'open_pct', 0)])
        baseline = dynamics.simulate(payload, LIB)
        with patch('dynamics.edge_flows', wraps=solver.edge_flows) as projection:
            result = dynamics.simulate({**payload, 'capture_edge_flows': True}, LIB)
        self.assertTrue(result['ok'], result)
        self.assertLessEqual(projection.call_count, len(result['samples']))
        old_rows = baseline['samples']
        self.assertTrue(all('edge_flows_lmin' not in row for row in old_rows))
        self.assertEqual(old_rows, [{name: value for name, value in row.items() if name != 'edge_flows_lmin'}
                                    for row in result['samples']])
        for row in result['samples']:
            flows = row['edge_flows_lmin']
            opening = (row['time_s'] > 2 or row['time_s'] == 2 and row['phase'] == 'after') and (
                row['time_s'] < 4 or row['time_s'] == 4 and row['phase'] == 'before')
            if opening:
                self.assertLess(flows[key(tank_edge)], 0)
                self.assertAlmostEqual(flows[key(tank_edge)], row['flows_lmin']['tank'], places=7)
                self.assertGreater(flows[key(tap_edge)], 0)
            else:
                self.assertEqual(flows[key(tank_edge)], 0)
                self.assertEqual(flows[key(tap_edge)], 0)
        json.dumps(result, allow_nan=False)

    def test_assembly_route_has_identical_signed_flow_entering_and_leaving_pipe(self):
        edge = connect('joint', 'p1', 'tank', 'in')
        graph = {'nodes': [part('tank', 'tank'), part('joint', 'tee'), part('tap', 'faucet', open_pct=100)],
                 'edges': [edge, connect('joint', 'p2', 'tap', 'in')]}
        expanded = add_assembly_tubes(graph)
        result = dynamics.simulate({**request(expanded, 2, mode='assembly', pressure_bar=2.2),
                                    'capture_edge_flows': True}, LIB)
        self.assertTrue(result['ok'], result)
        sample = result['samples'][0]
        q = sample['component_flows_lmin']['route-tube-0:pipe']
        self.assertLess(q, 0)
        before, after = expanded['edges'][:2]
        self.assertAlmostEqual(sample['edge_flows_lmin'][key(before)], q, places=7)
        self.assertAlmostEqual(sample['edge_flows_lmin'][key(after)], q, places=7)

    def test_non_boolean_capture_option_is_rejected(self):
        result = dynamics.simulate({'capture_edge_flows': 'true', 'duration_s': 1}, LIB)
        self.assertFalse(result['ok'])
        self.assertIn('布尔值', result['diagnostics'][0]['message'])


if __name__ == '__main__':
    unittest.main()
