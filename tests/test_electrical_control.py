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
    def test_relay_holding_contact_survives_release_of_start_signal(self):
        graph = relay_circuit()
        unwire(graph, 'n16', 'o_pump_m', 'relay1', 'c_minus')
        wire(graph, 'n17', 'e_minus', 'relay1', 'c_minus')
        wire(graph, 'relay1', 'no', 'relay1', 'c_plus')
        events = [event(1, 'n16', 'action', 'standby'), event(2, 'n17', 'enabled', False),
                  event(3, 'n17', 'enabled', True)]
        result = simulate(request(graph, 4, pressure_bar=1.9, events=events), LIB)
        self.assertEqual(result['status'], 'completed', result['diagnostics'])
        changes = [(e['time_s'], e['after']) for e in result['events'] if e['kind'] == 'relay_change']
        self.assertEqual(changes, [(0, True), (2, False)])
        self.assertAlmostEqual(result['totals']['pump_runtime_s'], 2)

    def test_independent_supplies_check_loads_per_source(self):
        graph = {'nodes': [], 'edges': []}
        for suffix in ('a', 'b'):
            supply = f'supply-{suffix}'
            pump = f'pump-{suffix}'
            add_component(graph, supply, 'power', {'max_a': 2})
            add_component(graph, pump, 'pump', {'current_a': 1.5})
            wire(graph, supply, 'e_plus', pump, 'e_plus')
            wire(graph, supply, 'e_minus', pump, 'e_minus')
        result = solver.solve_electric(graph, LIB, {})
        self.assertEqual(result['supply_max_a'], 4)
        self.assertEqual(result['total_current_a'], 3)
        self.assertEqual(result['warnings'], [])
        self.assertEqual([row['ok'] for row in result['supply_capacity']], [True, True])
        params(graph, 'supply-a')['max_a'] = 1
        params(graph, 'supply-b')['max_a'] = 5
        result = solver.solve_electric(graph, LIB, {})
        self.assertEqual(result['supply_max_a'], 6)
        self.assertEqual([row['ok'] for row in result['supply_capacity']], [False, True])
        self.assertTrue(any('容量不足' in warning and 'supply-a' in warning for warning in result['warnings']))

        circuit = circuit_graph(p_now=1.9, supply_max_a=1)
        add_component(circuit, 'idle-supply', 'power', {'max_a': 5})
        steady = solver.solve(circuit, LIB)
        capacity = steady['control']['capacity']
        self.assertFalse(capacity['ok'])
        self.assertLess(capacity['total_a'], capacity['max_a'])
        dynamic = simulate(request(circuit, 2, pressure_bar=1.9), LIB)
        self.assertEqual(dynamic['status'], 'completed', dynamic['diagnostics'])
        groups = dynamic['samples'][0]['electrical_capacity']['groups']
        self.assertEqual([group['ok'] for group in groups], [False, True])

    def test_parallel_power_sharing_is_unknown_and_opposing_polarity_blocks_drive(self):
        graph = {'nodes': [], 'edges': []}
        add_component(graph, 'source-a', 'power')
        add_component(graph, 'source-b', 'power')
        add_component(graph, 'pump', 'pump')
        wire(graph, 'source-a', 'e_plus', 'pump', 'e_plus')
        wire(graph, 'source-a', 'e_minus', 'pump', 'e_minus')
        wire(graph, 'source-a', 'e_plus', 'source-b', 'e_plus')
        wire(graph, 'source-a', 'e_minus', 'source-b', 'e_minus')
        parallel = solver.solve_electric(graph, LIB, {})
        self.assertTrue(parallel['load_state']['pump'])
        group, = parallel['supply_capacity']
        self.assertEqual(group['sources'], ['source-a', 'source-b'])
        self.assertEqual(group['draw_a'], 1.5)
        self.assertIsNone(group['ok'])
        self.assertTrue(any('分担电流' in warning for warning in parallel['warnings']))
        unwire(graph, 'source-a', 'e_plus', 'source-b', 'e_plus')
        unwire(graph, 'source-a', 'e_minus', 'source-b', 'e_minus')
        wire(graph, 'source-a', 'e_plus', 'source-b', 'e_minus')
        wire(graph, 'source-a', 'e_minus', 'source-b', 'e_plus')
        reversed_sources = solver.solve_electric(graph, LIB, {})
        self.assertFalse(reversed_sources['load_state']['pump'])
        self.assertEqual(reversed_sources['supply_capacity'], [])
        self.assertTrue(any('反极性' in warning for warning in reversed_sources['warnings']))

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
        graph = circuit_graph(supply_max_a=3)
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

    def test_complete_board_timer_relay_pump_chain_records_distinct_signals(self):
        graph = relay_circuit(programmable=True)
        timer = next(node for node in graph['nodes'] if node['id'] == 'relay1')
        timer.update(component_id='yyc_2s', params={'yyc_mode': 'P-22', 'yyc_a_s': 0.5})
        params(graph, 'n16')['action'] = 'standby'
        add_component(graph, 'coil-relay', 'relay')
        unwire(graph, 'relay1', 'no', 'n5', 'e1')
        wire(graph, 'relay1', 'no', 'coil-relay', 'c_plus')
        wire(graph, 'n17', 'e_minus', 'coil-relay', 'c_minus')
        wire(graph, 'n17', 'e_plus', 'coil-relay', 'com')
        wire(graph, 'coil-relay', 'no', 'n5', 'e1')
        schedule = [event(1, 'n16', 'action', 'make_water'), event(3, 'n16', 'action', 'standby'),
                    event(4, 'n17', 'enabled', False)]
        result = simulate(request(graph, 5, pressure_bar=1.9, events=schedule, sample_interval_s=5), LIB)
        self.assertEqual(result['status'], 'completed', result['diagnostics'])
        at = {row['time_s']: row for row in result['samples']}
        waiting = at[1]['electrical_status']
        self.assertTrue(waiting['n16']['powered'])
        self.assertTrue(waiting['n16']['outputs']['o_pump'])
        self.assertEqual(waiting['relay1'], {'kind': 'yyc_2s', 'powered': True, 'signal': True, 'contact': 'nc'})
        self.assertFalse(waiting['coil-relay']['coil'])
        self.assertFalse(at[1]['pumps']['n6'])
        running = at[1.5]['electrical_status']
        self.assertEqual(running['relay1']['contact'], 'no')
        self.assertTrue(running['coil-relay']['coil'])
        self.assertTrue(at[1.5]['pumps']['n6'])
        self.assertEqual(at[3]['electrical_status']['relay1']['contact'], 'nc')
        self.assertTrue(at[3]['electrical_status']['relay1']['powered'])
        self.assertFalse(at[4]['electrical_status']['relay1']['powered'])
        self.assertFalse(at[4]['electrical_status']['n16']['powered'])
        self.assertGreater(at[1.5]['electrical_capacity']['draw_a'], at[1]['electrical_capacity']['draw_a'])
        changes = [(row['time_s'], row['kind'], row['component_id'], row['after']) for row in result['events']]
        self.assertIn((1, 'electrical_signal_change', 'relay1', True), changes)
        self.assertIn((1.5, 'relay_coil_change', 'coil-relay', True), changes)
        self.assertIn((3, 'relay_coil_change', 'coil-relay', False), changes)
        self.assertIn((4, 'electrical_power_change', 'relay1', False), changes)
        exported, events = dynamic_csv({'result': result}, LIB)
        self.assertIn('relay1 IN 信号 (1=有效)', exported.decode('utf-8-sig'))
        self.assertIn('COM → NC', exported.decode('utf-8-sig'))
        self.assertIn('线圈通断', events.decode('utf-8-sig'))


if __name__ == '__main__':
    unittest.main()
