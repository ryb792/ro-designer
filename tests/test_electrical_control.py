"""Regression coverage for terminal nets, board outputs and timed controls."""

import unittest

from test_circuit import LIB, circuit_graph, solver
from test_dynamic import event, params, request, simulate
from simulation_export import dynamic_csv


def wire(graph, source, start, target, end):
    graph['edges'].append({'from_node': source, 'from_port': start, 'to_node': target, 'to_port': end})


def unwire(graph, source, start, target, end):
    graph['edges'].remove({'from_node': source, 'from_port': start, 'to_node': target, 'to_port': end})


def add_component(graph, nid, component, settings=None):
    graph['nodes'].append({'id': nid, 'component_id': component, 'params': settings or {}})


def relay_circuit(programmable=False):
    graph = circuit_graph(p_now=1.9)
    unwire(graph, 'n16', 'o_pump_p', 'n5', 'e1')
    add_component(graph, 'relay1', 'programmable_relay' if programmable else 'relay')
    if programmable:
        wire(graph, 'n17', 'e_plus', 'relay1', 'dc_plus')
        wire(graph, 'n17', 'e_minus', 'relay1', 'dc_minus')
        wire(graph, 'n16', 'o_pump_p', 'relay1', 'i_plus')
        wire(graph, 'n16', 'o_pump_m', 'relay1', 'i_minus')
    else:
        wire(graph, 'n16', 'o_pump_p', 'relay1', 'c_plus')
        wire(graph, 'n16', 'o_pump_m', 'relay1', 'c_minus')
    wire(graph, 'n17', 'e_plus', 'relay1', 'com')
    wire(graph, 'relay1', 'no', 'n5', 'e1')
    return graph


class ElectricalControlTests(unittest.TestCase):
    def test_board_drives_relay_then_series_pressure_contacts(self):
        graph = relay_circuit()
        for high_closed in (True, False):
            result = solver.solve_electric(graph, LIB, {'n5': True, 'n9': high_closed})
            self.assertTrue(result['relay_closed']['relay1'])
            self.assertIs(result['load_state']['pump'], high_closed)
        params(graph, 'n16')['action'] = 'standby'
        result = solver.solve_electric(graph, LIB, {'n5': True, 'n9': True})
        self.assertFalse(result['relay_closed']['relay1'])
        self.assertFalse(result['load_state']['pump'])

    def test_multiple_branches_and_isolated_groups(self):
        graph = circuit_graph()
        add_component(graph, 'split', 'terminal_block')
        unwire(graph, 'n16', 'o_inlet_p', 'n20', 'e_plus')
        unwire(graph, 'n16', 'o_flush_p', 'n21', 'e_plus')
        unwire(graph, 'n20', 'e_minus', 'n17', 'e_minus')
        unwire(graph, 'n21', 'e_minus', 'n17', 'e_minus')
        wire(graph, 'n16', 'o_inlet_p', 'split', 'a1')
        wire(graph, 'split', 'a2', 'n20', 'e_plus')
        wire(graph, 'split', 'a2', 'n21', 'e_plus')
        wire(graph, 'n17', 'e_minus', 'split', 'b1')
        wire(graph, 'split', 'b2', 'n20', 'e_minus')
        wire(graph, 'split', 'b3', 'n21', 'e_minus')
        result = solver.solve_electric(graph, LIB, {})
        self.assertTrue(result['load_state']['solenoid_inlet'])
        self.assertTrue(result['load_state']['flush_kit'])
        self.assertEqual(result['warnings'], [])
        wire(graph, 'n17', 'e_plus', 'split', 'b2')
        shorted = solver.solve_electric(graph, LIB, {})
        self.assertFalse(shorted['load_state']['solenoid_inlet'])
        self.assertFalse(shorted['load_state']['flush_kit'])
        self.assertTrue(any('短接' in warning for warning in shorted['warnings']))

    def test_rules_can_link_to_contact_disable_output_and_keep_legacy_mode(self):
        graph = circuit_graph(action='flushing')
        params(graph, 'n16')['control_rules'] = {
            'o_inlet': {'source': 'contact', 'component_id': 'n9', 'delay_s': 1.5},
            'o_flush': {'source': 'off'},
        }
        with_closed = solver.solve_electric(graph, LIB, {'n9': True})
        self.assertEqual(with_closed['controller']['n16']['outputs_on'], ['o_pump', 'o_inlet'])
        self.assertTrue(with_closed['rule_states']['n16']['o_inlet']['energized'])
        with_open = solver.solve_electric(graph, LIB, {'n9': False})
        self.assertEqual(with_open['controller']['n16']['outputs_on'], ['o_pump'])
        params(graph, 'n16')['control_rules']['o_inlet']['component_id'] = 'deleted-contact'
        missing = solver.solve_electric(graph, LIB, {'n9': True})
        self.assertEqual(missing['controller']['n16']['outputs_on'], ['o_pump'])
        self.assertTrue(any('触点不存在' in warning for warning in missing['warnings']))

    def test_dynamic_relay_timer_restarts_and_expires_between_samples(self):
        graph = relay_circuit(programmable=True)
        params(graph, 'relay1')['control_rules'] = {'contact': {'source': 'input', 'delay_s': 2.75}}
        schedule = [event(1, 'n16', 'action', 'standby'), event(3.12, 'n16', 'action', 'make_water'),
                    event(7, 'n16', 'action', 'standby')]
        result = simulate(request(graph, 8, pressure_bar=1.9, events=schedule, sample_interval_s=4), LIB)
        self.assertTrue(result['ok'], result['diagnostics'])
        relay_events = [entry for entry in result['events'] if entry['kind'] == 'relay_change']
        self.assertEqual([entry['after'] for entry in relay_events], [True, False])
        self.assertAlmostEqual(relay_events[0]['time_s'], 5.87)
        self.assertAlmostEqual(relay_events[1]['time_s'], 7)
        pump_events = [entry for entry in result['events'] if entry['kind'] in ('pump_start', 'pump_stop')]
        self.assertAlmostEqual(pump_events[0]['time_s'], 5.87)
        self.assertAlmostEqual(pump_events[1]['time_s'], 7)
        self.assertAlmostEqual(result['totals']['pump_runtime_s'], 1.13)
        waiting = result['samples'][0]['control_rules']['relay1']['contact']
        self.assertTrue(waiting['condition'])
        self.assertFalse(waiting['energized'])
        self.assertEqual(waiting['due_s'], 2.75)
        timeseries, events = dynamic_csv({'result': result}, LIB)
        self.assertIn('relay1 COM/NO 触点 接通时刻 (s)', timeseries.decode('utf-8-sig').splitlines()[0])
        self.assertIn('继电器触点切换', events.decode('utf-8-sig'))

    def test_simultaneous_timer_and_standby_does_not_pulse_output(self):
        graph = circuit_graph(p_now=1.9)
        params(graph, 'n16')['control_rules'] = {'o_pump': {'source': 'mode', 'delay_s': 2.0}}
        result = simulate(request(graph, 4, pressure_bar=1.9, events=[event(2, 'n16', 'action', 'standby')]), LIB)
        self.assertTrue(result['ok'], result['diagnostics'])
        self.assertFalse(any(entry['kind'] == 'pump_start' for entry in result['events']))
        self.assertEqual(result['totals']['pump_runtime_s'], 0)


    def test_yyc_triggered_cycle_finishes_each_sequence_then_accepts_another(self):
        graph = relay_circuit(programmable=True)
        timer = next(node for node in graph['nodes'] if node['id'] == 'relay1')
        timer.update(component_id='yyc_2s', params={'yyc_mode': 'P-45', 'yyc_a_s': 0.25,
                                                    'yyc_b_s': 0.5, 'yyc_c_count': 2})
        params(graph, 'n16')['action'] = 'standby'
        schedule = [event(at, 'n16', 'action', action) for at, action in
                    [(1, 'make_water'), (1.1, 'standby'), (3, 'make_water'), (3.1, 'standby')]]
        result = simulate(request(graph, 5, pressure_bar=1.9, events=schedule, sample_interval_s=5), LIB)
        self.assertEqual(result['status'], 'completed', result['diagnostics'])
        changes = [(row['time_s'], row['after']) for row in result['events']
                   if row['kind'] == 'relay_change' and row['component_id'] == 'relay1']
        self.assertEqual(changes, [(1, True), (1.25, False), (1.75, True), (2, False),
                                   (3, True), (3.25, False), (3.75, True), (4, False)])


if __name__ == '__main__':
    unittest.main()
