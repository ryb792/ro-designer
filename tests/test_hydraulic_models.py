"""P1 profile equations through the shared steady-state and dynamic solvers."""

from copy import deepcopy
import json
from pathlib import Path
import unittest

from test_circuit import LIB, circuit_graph

import dynamics
from hydraulic_models import PerformanceCurve, filmtec_temperature_factor
import solver


def params(graph, component_type):
    return next(node['params'] for node in graph['nodes'] if node['component_id'] == component_type)


def part(component_id, component_type, **data):
    return {'id': component_id, 'component_id': component_type, 'params': data}


def connection(source, target):
    return {'from_node': source, 'from_port': 'out', 'to_node': target, 'to_port': 'in'}


def element(result, identifier):
    return next(item for item in result['elements'] if item['id'] == identifier)


def factory(component_type):
    data_path = Path(__file__).resolve().parents[1] / 'backend' / 'data' / 'component_models.json'
    profiles = json.loads(data_path.read_text(encoding='utf-8'))['models']
    profile = next(profile for profile in profiles if profile['component_type'] == component_type)
    metadata = {key: profile[key] for key in ('id', 'manufacturer', 'model', 'source', 'version', 'source_kind', 'ranges')}
    return {**profile['params'], 'model_ref': metadata}


def add_assembly_tubes(graph):
    definitions = {record['id']: record for record in LIB['components']}
    electrical = {(node['id'], port['id']) for node in graph['nodes']
                  for port in definitions[node['component_id']]['ports'] if port.get('elec')}
    nodes, edges = list(graph['nodes']), []
    for index, edge in enumerate(graph['edges']):
        if (edge['from_node'], edge['from_port']) in electrical:
            edges.append(edge)
            continue
        tube = f'route-tube-{index}'
        nodes.append(part(tube, 'pipe', length_m=.15, inner_diameter_mm=4.3,
                          elevation_change_mm=0, assembly_route=True))
        edges.extend(({**edge, 'to_node': tube, 'to_port': 'in'},
                      {**edge, 'from_node': tube, 'from_port': 'out'}))
    return {'nodes': nodes, 'edges': edges}


class HydraulicProfilesTests(unittest.TestCase):
    def test_measured_pump_head_interpolates_and_warns_outside_domain(self):
        curve = [[0.5, 4], [1, 2], [2, 0]]
        source = part('feed', 'inlet', p_in=1, temperature_c=25)
        pump = part('pump1', 'pump', pump_curve=curve, model_ref={'ranges': {'head_bar': [0, 2]}})
        drain = part('drain', 'drain_outlet', q_rated=1, dp_rated=4)
        graph = {'nodes': [source, pump, drain], 'edges': [connection('feed', 'pump1'), connection('pump1', 'drain')]}
        result = solver.solve(graph, LIB)
        self.assertTrue(result['ok'], result)
        operating = element(result, 'pump1')
        self.assertGreater(operating['q_lmin'], 0.5)
        self.assertLess(operating['q_lmin'], 1)
        self.assertAlmostEqual(-operating['dp_bar'], 6 - 4 * operating['q_lmin'], places=3)
        self.assertTrue(any('head_bar 超出' in warning for warning in result['warnings']))
        drain['params']['dp_rated'] = 60
        beyond = solver.solve(graph, LIB)
        self.assertTrue(beyond['ok'], beyond)
        self.assertTrue(any('外推估计' in warning for warning in beyond['warnings']))

    def test_measured_filter_fitting_and_pipe_use_curve_and_reference_length(self):
        nodes = [part('feed', 'inlet', p_in=1.8), part('bent', 'elbow', loss_curve=[[0, 0], [1, .2]]),
                 part('tube', 'pipe', length_m=2, loss_reference_length_m=1, loss_curve=[[0, 0], [1, .3]]),
                 part('filter', 'pp', loss_curve=[[0, 0], [1, .5]]),
                 part('drain', 'drain_outlet', loss_curve=[[0, 0], [1, .5]])]
        graph = {'nodes': nodes, 'edges': [connection(left['id'], right['id']) for left, right in zip(nodes, nodes[1:])]}
        result = solver.solve(graph, LIB)
        self.assertTrue(result['ok'], result)
        for identifier, head_loss in [('bent', 0.2), ('tube', 0.6), ('filter', 0.5), ('drain', 0.5)]:
            item = element(result, identifier)
            self.assertAlmostEqual(item['q_lmin'], 1.0, places=4)
            self.assertAlmostEqual(item['dp_bar'], head_loss, places=4)

    def test_missing_and_invalid_curves_preserve_legacy_numeric_solution(self):
        original = circuit_graph()
        legacy = solver.solve(original, LIB)
        invalid = deepcopy(original)
        params(invalid, 'pump')['pump_curve'] = [[0, 2], [1, 3]]
        params(invalid, 'pp')['loss_curve'] = [[0, 0], [1, 0]]
        fallback = solver.solve(invalid, LIB)
        self.assertTrue(fallback['ok'], fallback)
        self.assertEqual(fallback['summary'], legacy['summary'])
        self.assertTrue(any('水泵扬程曲线' in warning for warning in fallback['warnings']))
        self.assertTrue(any('流阻曲线' in warning for warning in fallback['warnings']))

    def test_factory_models_share_water_flow_in_steady_and_dynamic_views(self):
        graph = circuit_graph(p_now=1.7)
        for kind in ('pump', 'ro_mem', 'pp', 'tank'):
            params(graph, kind).update(factory(kind))
        params(graph, 'inlet').update(temperature_c=25)
        for view, working_graph in (('schematic', graph), ('assembly', add_assembly_tubes(graph))):
            steady = solver.solve(working_graph, LIB)
            self.assertTrue(steady['ok'], steady)
            self.assertGreater(steady['summary']['perm_flow_lmin'], 0)
            self.assertTrue(any('其他流量的压降待实测' in warning for warning in steady['warnings']))
            result = dynamics.simulate({'graph': working_graph, 'mode': view, 'duration_s': 1,
                                        'initial_state': {'pressure_bar': 1.7, 'tds_ppm': 12}}, LIB)
            self.assertTrue(result['ok'], result)
            self.assertTrue(any('其他流量的压降待实测' in warning for warning in result['warnings']))
            self.assertAlmostEqual(result['samples'][0]['flows_lmin']['membrane'],
                                   steady['summary']['perm_flow_lmin'], places=4)

    def test_filmtec_temperature_and_tds_effects_are_directionally_correct(self):
        self.assertEqual(filmtec_temperature_factor(25), 1)
        self.assertAlmostEqual(filmtec_temperature_factor(10), 0.58, places=2)
        graph = circuit_graph(p_now=1.7)
        params(graph, 'ro_mem').update(factory('ro_mem'))
        feed = params(graph, 'inlet')
        feed['temperature_c'] = 10
        cold = solver.solve(graph, LIB)
        feed['temperature_c'] = 35
        warm = solver.solve(graph, LIB)
        feed['tds_in'] = 1800
        saline = solver.solve(graph, LIB)
        for result in (cold, warm, saline):
            self.assertTrue(result['ok'], result)
        self.assertGreater(warm['summary']['perm_flow_lmin'], cold['summary']['perm_flow_lmin'])
        self.assertLess(saline['summary']['perm_flow_lmin'], warm['summary']['perm_flow_lmin'])
        feed['temperature_c'] = 50
        overtemperature = solver.solve(graph, LIB)
        self.assertTrue(any('temperature_c 超出' in warning for warning in overtemperature['warnings']))
        feed['temperature_c'] = None
        unspecified = solver.solve(graph, LIB)
        self.assertTrue(any('额定测试水温' in warning for warning in unspecified['warnings']))

    def test_curve_validation_rejects_nonphysical_shapes(self):
        self.assertAlmostEqual(PerformanceCurve.read([[1, 2], [2, 5]]).value(0.5), 1)
        for shape in ([[0, .1], [1, .5]], [[0, 0], [1, 0]], [[1, 0.1], [1, 0.2]], [[1, True], [2, 3]]):
            with self.assertRaises(ValueError):
                PerformanceCurve.read(shape)

    def test_invalid_water_parameters_are_rejected_in_both_solvers(self):
        cases = [('ro_mem', 'gpd', 0), ('ro_mem', 'rejection', 101), ('check_valve', 'crack_p', -.3),
                 ('pp', 'dp_rated', -.1), ('faucet', 'open_pct', 125), ('solenoid_inlet', 'open', 'false')]
        for kind, field, value in cases:
            with self.subTest(kind=kind, field=field):
                graph = circuit_graph()
                params(graph, kind)[field] = value
                steady = solver.solve(graph, LIB)
                self.assertFalse(steady['ok'])
                self.assertIn(field, steady['error'])
                dynamic = dynamics.simulate({'graph': graph, 'duration_s': 1,
                                             'initial_state': {'volume_l': 0}}, LIB)
                self.assertEqual(dynamic['status'], 'stopped')
                self.assertIn(field, dynamic['diagnostics'][0]['message'])


if __name__ == '__main__':
    unittest.main()
