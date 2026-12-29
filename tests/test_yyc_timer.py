"""Timed transitions and front-panel time ranges for the YYC-2S reference model."""

import sys
import unittest
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))

from yyc_timer import SUPPORTED_MODES, evaluate_timer
from test_electrical_control import LIB, add_component, relay_circuit, solver, wire
from test_dynamic import event, params, request, simulate


def settings(mode, a_s=1.25, b_s=0.78, **kwargs):
    return {'yyc_mode': mode, 'yyc_a_s': a_s, 'yyc_b_s': b_s, **kwargs}


class TimerModesTests(unittest.TestCase):
    def assert_transitions(self, mode, steps, a_s=1.25, b_s=0.78, **kwargs):
        memory = None
        configuration = settings(mode, a_s, b_s, **kwargs)
        for now, powered, signal, energized, due, *next_state in steps:
            with self.subTest(mode=mode, now=now):
                previous = deepcopy(memory)
                state, result, warning = evaluate_timer(configuration, powered, signal, now, memory)
                self.assertEqual(memory, previous)
                memory = result
                self.assertIsNone(warning)
                self.assertIs(state['energized'], energized)
                self.assertEqual(state['mode'], mode)
                if due is None:
                    self.assertIsNone(state['due_s'])
                    self.assertIsNone(state['next_energized'])
                else:
                    self.assertAlmostEqual(state['due_s'], due, places=9)
                    self.assertGreater(state['due_s'], now + 1e-7)
                    self.assertIs(state['next_energized'], next_state[0] if next_state else not energized)
                if not powered:
                    self.assertIsNone(memory)

    def test_momentary_follows_signal_only_while_powered(self):
        self.assert_transitions('P-11', [(0, False, True, False, None), (1, True, False, False, None),
                                         (2, True, True, True, None), (3, True, False, False, None)])

    def test_all_codes_shown_in_the_chinese_manual_are_supported(self):
        expected = tuple(f'P-{number}' for begin in (11, 21, 31, 41) for number in range(begin, begin + 8))
        self.assertEqual(SUPPORTED_MODES, expected)
        for mode in expected:
            state, _, warning = evaluate_timer(settings(mode), True, False, 0)
            self.assertEqual(state['mode'], mode)
            self.assertIsNone(warning)

    def test_self_lock_toggles_once_at_each_rising_edge_and_resets_on_power_loss(self):
        self.assert_transitions('P-12', [(0, True, False, False, None), (1, True, True, True, None),
                                         (2, True, True, True, None), (3, True, False, True, None),
                                         (4, True, True, False, None), (5, True, False, False, None),
                                         (6, True, True, True, None), (7, False, True, False, None),
                                         (8, True, False, False, None)])

    def test_pulse_ignores_or_restarts_after_a_new_rising_edge(self):
        opening = [(0, True, True, True, 1.25), (0.25, True, False, True, 1.25)]
        self.assert_transitions('P-13', [*opening, (0.5, True, True, True, 1.25),
                                         (1.25, True, True, False, None), (2, True, True, False, None),
                                         (2.25, True, False, False, None), (2.5, True, True, True, 3.75)])
        self.assert_transitions('P-14', [*opening, (0.5, True, True, True, 1.75),
                                         (1.25, True, True, True, 1.75), (1.75, True, True, False, None)])

    def test_running_pulse_accumulates_or_resets_on_a_subsequent_rising_edge(self):
        opening = [(0, True, True, True, 1.25), (0.25, True, False, True, 1.25)]
        self.assert_transitions('P-15', [*opening, (0.5, True, True, True, 2.5),
                                         (0.6, True, False, True, 2.5), (0.75, True, True, True, 3.75),
                                         (3.75, True, True, False, None)])
        self.assert_transitions('P-16', [*opening, (0.5, True, True, False, None),
                                         (0.75, True, True, False, None), (1, True, False, False, None),
                                         (1.25, True, True, True, 2.5), (2.5, True, True, False, None)])

    def test_signal_loss_delay_cancels_and_restarts(self):
        self.assert_transitions('P-17', [(0, True, False, False, None), (1, True, True, True, None),
                                         (1.5, True, False, True, 2.75), (2, True, True, True, None),
                                         (2.25, True, False, True, 3.5), (3.5, True, False, False, None)])

    def test_on_delay_requires_signal_to_stay_high(self):
        self.assert_transitions('P-22', [(0, True, True, False, 1.25), (1.25, True, False, False, None),
                                         (2, True, True, False, 3.25), (3.25, True, True, True, None),
                                         (4, True, False, False, None)])

    def test_signal_edge_starts_latched_on_delay_irrespective_of_following_signal_level(self):
        self.assert_transitions('P-21', [(0, True, False, False, None), (1, True, True, False, 2.25),
                                         (1.1, True, False, False, 2.25), (1.5, True, True, False, 2.25),
                                         (2.25, True, True, True, None), (3, True, False, True, None),
                                         (4, False, False, False, None)])

    def test_lost_signal_delays_energizing_then_new_signal_releases_immediately(self):
        self.assert_transitions('P-23', [(0, True, False, False, 1.25), (0.5, True, True, False, None),
                                         (1, True, False, False, 2.25), (2.25, True, False, True, None),
                                         (3, True, True, False, None), (4, True, False, False, 5.25)])

    def test_double_delay_cancels_bounce_in_either_direction(self):
        self.assert_transitions('P-24', [(0, True, False, False, None), (0.1, True, True, False, 1.35),
                                         (0.2, True, False, False, None), (0.5, True, True, False, 1.75),
                                         (1.75, True, True, True, None), (2, True, False, True, 3.25),
                                         (2.5, True, True, True, None), (3, True, False, True, 4.25),
                                         (4.25, True, False, False, None)])

    def test_qualified_toggle_and_both_edge_pulses_are_distinct(self):
        self.assert_transitions('P-25', [(0, True, True, False, 1.25), (1, True, False, False, None),
                                         (2, True, True, False, 3.25), (3.25, True, True, True, None),
                                         (4, True, True, True, None), (5, True, False, True, None),
                                         (6, True, True, True, 7.25), (7.25, True, True, False, None)])
        self.assert_transitions('P-26', [(0, True, False, False, None), (1, True, True, True, 2.25),
                                         (1.5, True, False, True, 2.75), (2.25, True, False, True, 2.75),
                                         (2.75, True, False, False, None), (3, True, True, True, 4.25),
                                         (4.25, True, True, False, None), (5, True, False, True, 6.25)])

    def test_watchdog_rearms_on_repeated_pulses_but_not_on_a_sustained_level(self):
        self.assert_transitions('P-27', [(0, True, False, False, 1.25), (1, True, True, False, 2.25),
                                         (1.1, True, False, False, 2.25), (2, True, True, False, 3.25),
                                         (3.25, True, True, True, None), (4, True, False, True, None),
                                         (5, True, True, False, 6.25), (6.25, True, True, True, None)])

    def test_module_power_modes_reset_on_power_loss_and_ignore_input(self):
        self.assert_transitions('P-18', [(0, True, False, True, 1.25), (0.5, True, True, True, 1.25),
                                         (1.25, True, True, False, None), (2, False, True, False, None),
                                         (3, True, False, True, 4.25), (4.25, True, False, False, None)])
        self.assert_transitions('P-28', [(0, True, True, False, 1.25), (0.5, False, True, False, None),
                                         (1, True, False, False, 2.25), (2.25, True, False, True, None),
                                         (3, False, True, False, None)])

    def test_cycle_uses_absolute_power_on_time_and_remains_stable_at_boundaries(self):
        self.assert_transitions('P-31', [(0, True, False, True, 0.01), (0.01, True, True, False, 0.04),
                                         (0.04, True, True, True, 0.05), (0.05 - 5e-8, True, False, False, 0.08),
                                         (20.01, True, False, False, 20.04), (20.04, True, True, True, 20.05),
                                         (21, False, False, False, None), (23, True, False, True, 23.01)],
                                a_s=0.01, b_s=0.03)

    def test_signal_cycle_can_be_level_controlled_or_edge_toggled(self):
        start = [(0, True, False, False, None), (1, True, True, True, 2.25)]
        self.assert_transitions('P-32', [*start, (1.5, True, False, False, None),
                                         (2, True, True, True, 3.25), (3.25, True, True, False, 4.03),
                                         (4.03, True, True, True, 5.28)])
        self.assert_transitions('P-33', [*start, (1.5, True, False, True, 2.25),
                                         (2.25, True, False, False, 3.03), (2.5, True, True, False, None),
                                         (3, True, False, False, None), (4, True, True, True, 5.25)])

    def test_delayed_pulse_can_start_at_power_on_or_at_an_input_edge(self):
        self.assert_transitions('P-34', [(0, True, False, False, 1.25), (0.5, True, True, False, 1.25),
                                         (1.25, True, True, True, 2.03), (2.03, True, True, False, None),
                                         (3, False, True, False, None), (4, True, True, False, 5.25)])
        self.assert_transitions('P-35', [(0, True, False, False, None), (1, True, True, False, 2.25),
                                         (1.1, True, False, False, 2.25), (2.25, True, False, True, 3.03),
                                         (2.5, True, True, True, 3.03), (3.03, True, True, False, None)])
        self.assert_transitions('P-36', [(0, True, True, False, 1.25), (0.5, True, False, False, None),
                                         (1, True, True, False, 2.25), (2.25, True, True, True, 3.03),
                                         (2.5, True, False, False, None), (3, True, True, False, 4.25),
                                         (4.25, True, True, True, 5.03), (5.03, True, True, False, None)])

    def test_fixed_sequence_holds_cooldown_or_repeats_one_pulse(self):
        start = [(0, True, True, True, 1.25), (0.5, True, False, True, 1.25)]
        self.assert_transitions('P-37', [*start, (1.25, True, False, False, 2.03, None),
                                         (1.5, True, True, False, 2.03, None), (2.03, True, True, False, None),
                                         (3, True, False, False, None), (4, True, True, True, 5.25)])
        self.assert_transitions('P-38', [*start, (1.25, True, False, False, 2.03),
                                         (1.5, True, True, False, 2.03), (2.03, True, True, True, 3.28),
                                         (3.28, True, True, False, None)])

    def test_falling_edge_sequences_and_sustained_low_qualification(self):
        start = [(0, True, False, False, None), (1, True, True, False, None)]
        self.assert_transitions('P-41', [*start, (2, True, False, True, 3.25),
                                         (2.5, True, True, True, 3.25), (3.25, True, True, False, None)])
        self.assert_transitions('P-42', [*start, (2, True, False, False, 3.25),
                                         (2.5, True, True, False, 3.25), (3.25, True, True, True, 4.03),
                                         (4.03, True, True, False, None)])
        self.assert_transitions('P-43', [*start, (2, True, False, False, 3.25),
                                         (2.5, True, True, False, None), (3, True, False, False, 4.25),
                                         (4.25, True, False, True, 5.03), (4.75, True, True, True, 5.03),
                                         (5.03, True, True, False, None)])

    def test_finite_cycle_runs_exact_count_and_edge_trigger_can_repeat(self):
        self.assert_transitions('P-44', [(0, True, False, True, 1), (1, True, False, False, 1.5),
                                         (1.5, True, False, True, 2.5), (2.5, True, False, False, 3, None),
                                         (3, True, False, False, None), (4, True, True, False, None)],
                                a_s=1, b_s=0.5, yyc_c_count=2)
        self.assert_transitions('P-45', [(0, True, False, False, None), (1, True, True, True, 2),
                                         (2, True, False, False, 2.5, None), (2.25, True, True, False, 2.5, None),
                                         (2.5, True, True, False, None), (3, True, False, False, None),
                                         (3.25, True, True, True, 4.25), (4.25, True, False, False, 4.75, None),
                                         (4.75, True, True, True, 5.75)], a_s=1, b_s=0.5, yyc_c_count=1)

    def test_count_threshold_uses_edges_and_window_ignores_expired_pulses(self):
        threshold = [(0, True, True, False, None), (0.5, True, True, False, None),
                     (1, True, False, False, None), (2, True, True, False, None), (3, True, False, False, None)]
        self.assert_transitions('P-46', [*threshold, (4, True, True, True, None), (6, True, False, True, None),
                                         (7, False, True, False, None), (8, True, True, False, None)], yyc_a_count=2)
        self.assert_transitions('P-47', [*threshold, (4, True, True, True, 4.78), (4.78, True, False, False, None),
                                         (5, True, True, False, None), (6, True, False, False, None),
                                         (7, True, True, False, None)], yyc_a_count=2)
        self.assert_transitions('P-48', [(0, True, True, False, 1, None), (0.25, True, False, False, 1, None),
                                         (0.8, True, True, False, 1, None), (0.9, True, False, False, 1, None),
                                         (1, True, True, False, 1.8, None), (1.1, True, False, False, 1.8, None),
                                         (1.25, True, True, True, 2.03), (2.03, True, True, False, None),
                                         (3, True, False, False, None), (4, True, True, False, 5, None),
                                         (5, True, True, False, None)], yyc_a_count=2, yyc_c_s=1)

    def test_steady_state_uses_settled_contact_or_warns_about_cycle(self):
        for mode in ('P-11', 'P-17', 'P-22', 'P-24', 'P-28'):
            state, memory, warning = evaluate_timer(settings(mode), True, True)
            self.assertTrue(state['energized'], mode)
            self.assertIsNone(memory)
            self.assertIsNone(warning)
        for mode in ('P-13', 'P-14', 'P-18', 'P-31'):
            state, memory, warning = evaluate_timer(settings(mode), True, True)
            self.assertFalse(state['energized'], mode)
            self.assertIsNone(memory)
            self.assertEqual(bool(warning), mode == 'P-31')

    def test_only_front_panel_time_ranges_are_valid(self):
        for seconds in (0.01, 9.99, 10, 99.9, 999, 1020, 59940):
            with self.subTest(valid=seconds):
                state, _, warning = evaluate_timer(settings('P-28', seconds), True, False, 0)
                self.assertIsNone(warning)
                self.assertEqual(state['due_s'], seconds)
        for seconds in (0, 0.005, 10.01, 99.99, 999.1, 1000, 59941, True, None):
            with self.subTest(invalid=seconds):
                state, memory, warning = evaluate_timer(settings('P-28', seconds), True, False, 0)
                self.assertFalse(state['energized'])
                self.assertIsNone(memory)
                self.assertTrue(warning)
        state, _, warning = evaluate_timer(settings('P-31', 1.0, 1000), True, False, 0)
        self.assertFalse(state['energized'])
        self.assertTrue(warning)

    def test_count_fields_require_integers_and_other_modes_ignore_unused_values(self):
        for value in (True, 0, -1, 1000, 1.25, None):
            for mode, key in [('P-45', 'yyc_c_count'), ('P-48', 'yyc_a_count')]:
                state, memory, warning = evaluate_timer(settings(mode, **{key: value}), True, True, 0)
                self.assertFalse(state['energized'])
                self.assertIsNone(memory)
                self.assertTrue(warning)
        state, _, warning = evaluate_timer(settings('P-48', yyc_c_s=1000), True, True, 0)
        self.assertIsNone(state['due_s'])
        self.assertTrue(warning)
        state, _, warning = evaluate_timer(settings('P-11', 0, 9999, yyc_a_count=False), True, True, 0)
        self.assertTrue(state['energized'])
        self.assertIsNone(warning)


class TimerCircuitTests(unittest.TestCase):
    def graph(self, mode, a_s=1.25, b_s=0.78):
        graph = relay_circuit(programmable=True)
        record = next(node for node in graph['nodes'] if node['id'] == 'relay1')
        record['component_id'] = 'yyc_2s'
        record['params'] = settings(mode, a_s, b_s)
        return graph

    def assert_relay_events(self, result, expected):
        self.assertTrue(result['ok'], result['diagnostics'])
        actual = [(entry['time_s'], entry['after']) for entry in result['events']
                  if entry['kind'] == 'relay_change' and entry['component_id'] == 'relay1']
        self.assertEqual(len(actual), len(expected))
        for (time, on), (expected_time, expected_on) in zip(actual, expected):
            self.assertAlmostEqual(time, expected_time)
            self.assertIs(on, expected_on)

    def test_com_transfers_between_no_and_nc_and_releases_without_module_supply(self):
        graph = self.graph('P-11')
        add_component(graph, 'spare', 'solenoid_inlet')
        wire(graph, 'relay1', 'nc', 'spare', 'e_plus')
        wire(graph, 'n17', 'e_minus', 'spare', 'e_minus')
        contacts = {'n5': True, 'n9': True}

        def check(energized):
            result = solver.solve_electric(graph, LIB, contacts)
            loads = {load['id']: load['powered'] for load in result['loads']}
            self.assertFalse(result['warnings'])
            self.assertIs(result['relay_closed']['relay1'], energized)
            self.assertIs(loads['n6'], energized)
            self.assertIs(loads['spare'], not energized)

        check(True)
        params(graph, 'n16')['action'] = 'standby'
        check(False)
        params(graph, 'n16')['action'] = 'make_water'
        graph['edges'] = [edge for edge in graph['edges'] if not (
            edge['to_node'] == 'relay1' and edge['to_port'] == 'dc_plus')]
        check(False)

    def test_power_on_pulse_resets_when_scheduled_supply_switches_off_and_on(self):
        graph = self.graph('P-18')
        schedule = [event(0.5, 'n17', 'enabled', False), event(2, 'n17', 'enabled', True)]
        result = simulate(request(graph, 5, pressure_bar=1.9, events=schedule, sample_interval_s=2), LIB)
        self.assert_relay_events(result, [(0, True), (0.5, False), (2, True), (3.25, False)])
        self.assertAlmostEqual(result['totals']['pump_runtime_s'], 1.75)

    def test_cycle_switches_at_timer_boundaries_between_regular_samples(self):
        graph = self.graph('P-31', 0.25, 0.35)
        result = simulate(request(graph, 2, pressure_bar=1.9, sample_interval_s=1), LIB)
        self.assert_relay_events(result, [(0, True), (0.25, False), (0.6, True), (0.85, False),
                                          (1.2, True), (1.45, False), (1.8, True)])
        self.assertAlmostEqual(result['totals']['pump_runtime_s'], 0.95)

    def test_finite_cycle_schedules_the_last_off_phase_without_a_false_contact_transition(self):
        graph = self.graph('P-45', 0.5, 0.5)
        params(graph, 'relay1')['yyc_c_count'] = 2
        schedule = [event(1.6, 'n16', 'action', 'standby'), event(1.75, 'n16', 'action', 'make_water'),
                    event(2, 'n16', 'action', 'standby'), event(2.25, 'n16', 'action', 'make_water')]
        result = simulate(request(graph, 5, pressure_bar=1.9, events=schedule, sample_interval_s=2.5), LIB)
        self.assert_relay_events(result, [(0, True), (0.5, False), (1, True), (1.5, False),
                                          (2.25, True), (2.75, False), (3.25, True), (3.75, False)])
        phase = next(row for row in result['samples'] if row['time_s'] == 1.5 and row['phase'] == 'after')
        contact = phase['control_rules']['relay1']['contact']
        self.assertEqual(contact['due_s'], 2)
        self.assertIsNone(contact['next_energized'])

    def test_pulse_window_discards_boundary_pulse_when_external_event_is_simultaneous(self):
        graph = self.graph('P-48', b_s=0.35)
        params(graph, 'relay1').update({'yyc_a_count': 1, 'yyc_c_s': 1})
        params(graph, 'n16')['action'] = 'standby'
        schedule = [event(0.1, 'n16', 'action', 'make_water'), event(0.2, 'n16', 'action', 'standby'),
                    event(1.1, 'n16', 'action', 'make_water'), event(1.2, 'n16', 'action', 'standby'),
                    event(1.6, 'n16', 'action', 'make_water')]
        result = simulate(request(graph, 3, pressure_bar=1.9, events=schedule, sample_interval_s=2), LIB)
        self.assert_relay_events(result, [(1.6, True), (1.95, False)])


if __name__ == '__main__':
    unittest.main()
