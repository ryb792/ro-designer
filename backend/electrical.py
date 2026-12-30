"""Low-voltage control by terminal continuity and isolated dry contacts."""

from dataclasses import dataclass

from hydraulic_models import number
from yyc_timer import evaluate_timer


LOAD_CURRENT_A = {'pump': 1.5, 'solenoid_inlet': 0.3, 'flush_kit': 0.3, 'flush_valve_2way': 0.3}
BOARD_MODES = {
    'make_water': ('o_pump', 'o_inlet'),
    'flushing': ('o_pump', 'o_inlet', 'o_flush'),
    'pure_flush': ('o_flush',),
    'standby': (),
}
BOARD_OUTPUTS = ('o_pump', 'o_inlet', 'o_flush')
SWITCH_TYPES = ('high_switch', 'low_switch')
RELAY_TYPES = ('relay', 'programmable_relay', 'yyc_2s')
TIMER_TOL_S = 1e-7
MAX_DELAY_S = 86400


class Nets:
    def __init__(self, connections, sources):
        self.parents = {}
        for a, b in connections:
            self.parents[self.root(a)] = self.root(b)
        grouped = {}
        self.shorted = set()
        for source in sources:
            plus, minus = self.root((source, 'e_plus')), self.root((source, 'e_minus'))
            if plus == minus:
                self.shorted.add(source)
            else:
                grouped.setdefault((plus, minus), []).append(source)
        self.conflicting = set()
        self.supply_groups = []
        self.source_at = {}
        for (plus, minus), group in grouped.items():
            if (minus, plus) in grouped:
                self.conflicting.update(group)
            else:
                self.supply_groups.append(group)
                self.source_at[(plus, minus)] = group[0]

    def root(self, terminal):
        while self.parents.get(terminal, terminal) != terminal:
            parent = self.parents[terminal]
            self.parents[terminal] = self.parents.get(parent, parent)
            terminal = self.parents[terminal]
        return terminal

    def source(self, node, plus, minus):
        return self.source_at.get((self.root((node, plus)), self.root((node, minus))))


@dataclass(frozen=True)
class Rule:
    source: str
    component_id: str | None = None
    delay_s: float = 0.0


def _rules(elements, warnings):
    rules = {}
    for nid, (kind, params) in elements.items():
        if kind == 'controller':
            outputs, default = BOARD_OUTPUTS, 'mode'
        elif kind == 'programmable_relay':
            outputs, default = ('contact',), 'input'
        else:
            continue
        raw = params.get('control_rules', {})
        if not isinstance(raw, dict):
            warnings.add(f'元件 {nid} 的控制规则格式无效，输出已关闭')
            rules[nid] = {output: Rule('off') for output in outputs}
            continue
        rules[nid] = {}
        for output in outputs:
            config = raw.get(output, {'source': default})
            rule = _read_rule(config, default, nid, elements)
            if rule is None:
                warnings.add(f'元件 {nid} 的 {output} 规则无效或引用的触点不存在，输出已关闭')
            rules[nid][output] = rule or Rule('off')
    return rules


def _read_rule(config, default, nid, elements):
    if not isinstance(config, dict):
        return None
    source = config.get('source', default)
    delay = config.get('delay_s', 0)
    target = config.get('component_id')
    if source not in (default, 'always', 'contact', 'off') or not number(delay) or not 0 <= delay <= MAX_DELAY_S:
        return None
    if source == 'contact':
        if not isinstance(target, str) or target == nid or target not in elements:
            return None
        if elements[target][0] not in SWITCH_TYPES + RELAY_TYPES:
            return None
    return Rule(source, target if source == 'contact' else None, float(delay))


def _trigger(rule, mode_active, input_active, contacts):
    if rule.source == 'contact':
        return contacts.get(rule.component_id, False)
    return {'always': True, 'mode': mode_active, 'input': input_active, 'off': False}[rule.source]


def _timed_state(rule, condition, key, time_s, previous, started):
    due = None
    if condition and time_s is not None and rule.delay_s > TIMER_TOL_S:
        since = previous.get(key, time_s)
        started[key] = since
        deadline = since + rule.delay_s
        if deadline > time_s + TIMER_TOL_S:
            due = deadline
    return {'condition': condition, 'energized': condition and due is None, 'delay_s': rule.delay_s, 'due_s': due}


def _active_connections(outputs, relays, changeovers):
    for nid, group, sid in outputs:
        yield (nid, f'{group}_p'), (sid, 'e_plus')
        yield (nid, f'{group}_m'), (sid, 'e_minus')
    for nid in relays:
        yield (nid, 'com'), (nid, 'no')
    for nid in changeovers:
        if nid not in relays:
            yield (nid, 'com'), (nid, 'nc')


def _evaluate(elements, nets, rules, contacts, time_s, previous):
    outputs, relays, states, started = [], [], {}, {}
    timer_warnings = set()
    for nid, (kind, params) in elements.items():
        if kind == 'relay':
            if nets.source(nid, 'c_plus', 'c_minus') is not None:
                relays.append(nid)
            continue
        if kind == 'yyc_2s':
            powered = nets.source(nid, 'dc_plus', 'dc_minus') is not None
            signal = nets.source(nid, 'i_plus', 'i_minus') is not None
            key = nid, 'yyc_2s'
            state, memory, warning = evaluate_timer(params, powered, signal, time_s, previous.get(key))
            states[nid] = {'contact': state}
            if memory is not None:
                started[key] = memory
            if state['energized']:
                relays.append(nid)
            if warning:
                timer_warnings.add(f'YYC-2S {nid}：{warning}')
            continue
        if nid not in rules:
            continue
        supply = nets.source(nid, 'dc_plus', 'dc_minus')
        action = params.get('action', 'make_water')
        preset = BOARD_MODES.get(action, ()) if isinstance(action, str) else ()
        board = kind == 'controller'
        input_active = not board and nets.source(nid, 'i_plus', 'i_minus') is not None
        states[nid] = {}
        for output, rule in rules[nid].items():
            enabled = supply is not None and (not board or action != 'standby')
            condition = enabled and _trigger(rule, output in preset, input_active, contacts)
            state = states[nid][output] = _timed_state(rule, condition, (nid, output), time_s, previous, started)
            if state['energized']:
                if board:
                    outputs.append((nid, output, supply))
                else:
                    relays.append(nid)
    return tuple(outputs), tuple(relays), states, started, timer_warnings


def _electrical_connections(elements, edges, ports, switches):
    wires = []
    for edge in edges:
        a = edge.get('from_node'), edge.get('from_port')
        b = edge.get('to_node'), edge.get('to_port')
        if a[1] in ports.get(a[0], ()) and b[1] in ports.get(b[0], ()):
            wires.append((a, b))
    internal = [((nid, 'e1'), (nid, 'e2')) for nid, closed in switches.items() if closed]
    for nid, (kind, _) in elements.items():
        if kind == 'terminal_block':
            for row in ('a', 'b'):
                internal.extend(((nid, f'{row}1'), (nid, f'{row}{index}')) for index in (2, 3))
    return wires, internal


def _load_results(elements, connected, nets, names):
    loads, load_state, draw_by_source = [], {}, {}
    for nid, (kind, params) in elements.items():
        if kind not in LOAD_CURRENT_A:
            continue
        wired = (nid, 'e_plus') in connected or (nid, 'e_minus') in connected
        source = nets.source(nid, 'e_plus', 'e_minus') if wired else None
        rating = params.get('current_a', LOAD_CURRENT_A[kind])
        rating = rating if number(rating) and rating >= 0 else LOAD_CURRENT_A[kind]
        powered = source is not None
        if powered:
            draw_by_source[source] = draw_by_source.get(source, 0.0) + rating
        loads.append({'id': nid, 'comp_id': kind, 'name': names[kind], 'wired': wired,
                      'powered': powered, 'current_a': round(rating, 2) if powered else 0.0,
                      'rated_a': round(rating, 2)})
        if wired:
            load_state[kind] = powered or bool(load_state.get(kind))
        else:
            load_state.setdefault(kind, None)
    return loads, load_state, draw_by_source


def _supply_capacity(groups, draw_by_source, elements, warnings):
    capacity = []
    for group in groups:
        ratings = [elements[source][1].get('max_a', 2.0) for source in group]
        limit = sum(ratings) if all(number(rating) and rating >= 0 for rating in ratings) else None
        draw = draw_by_source.get(group[0], 0.0)
        overload = limit is not None and draw > limit + 1e-9
        labels = '、'.join(group)
        if overload:
            warnings.add(f'电源容量不足：{labels} 的泵阀负载 {draw:g} A 超过额定 {limit:g} A')
        if len(group) > 1 and draw > 0:
            warnings.add(f'电源 {labels} 同极并联，仿真无法确定各电源的分担电流')
        if limit is None:
            warnings.add(f'电源 {labels} 缺少有效额定电流，无法核对容量')
        capacity.append({'sources': group, 'draw_a': round(draw, 6), 'limit_a': limit,
                         'ok': False if overload else True if limit is not None and len(group) == 1 else None})
    return capacity


def solve_electric(graph, lib, contacts, *, time_s=None, timer_started=None):
    """Resolve ideal DC paths. Times are evaluated against immutable event history.

    Omitting time_s asks for the settled state after true conditions have held
    for their configured delay. Timer history is only committed by dynamics.
    """
    definitions = {entry['id']: entry for entry in lib['components']}
    elements, ports = {}, {}
    for node in graph.get('nodes', []):
        kind = node.get('component_id') or node.get('type')
        definition = definitions.get(kind, {})
        terminal_ids = {port['id'] for port in definition.get('ports', []) if port.get('elec')}
        if terminal_ids:
            nid = node['id']
            ports[nid] = terminal_ids
            defaults = {param['key']: param.get('default') for param in definition.get('params', [])}
            elements[nid] = kind, {**defaults, **(node.get('params') or {})}
    switches = {nid: bool(contacts.get(nid, params.get('contact_now') != 'open'))
                for nid, (kind, params) in elements.items() if kind in SWITCH_TYPES}
    wires, internal = _electrical_connections(elements, graph.get('edges', []), ports, switches)
    fixed_connections = [*wires, *internal]
    sources = [nid for nid, (kind, _) in elements.items() if kind == 'power']
    powered_sources = [nid for nid in sources if elements[nid][1].get('enabled', True) is True]
    relay_ids = [nid for nid, (kind, _) in elements.items() if kind in RELAY_TYPES]
    changeovers = [nid for nid in relay_ids if elements[nid][0] == 'yyc_2s']
    warnings, shorted, conflicting = set(), set(), set()
    rules = _rules(elements, warnings)
    previous = timer_started or {}
    outputs, relays = previous.get('settled_topology', ((), ())) if time_s is not None else ((), ())
    # Begin at the previously settled contacts so a NO holding connection
    # keeps supplying its coil after the momentary start signal disappears.
    outputs = tuple(item for item in outputs if item[0] in rules and item[2] in powered_sources)
    relays = tuple(nid for nid in relays if nid in relay_ids)
    seen = set()
    for _ in range(sum(map(len, rules.values())) + len(relay_ids) + 2):
        nets = Nets([*fixed_connections, *_active_connections(outputs, relays, changeovers)], powered_sources)
        shorted.update(nets.shorted)
        conflicting.update(nets.conflicting)
        observed_contacts = {**switches, **dict.fromkeys(relays, True)}
        next_outputs, next_relays, states, started, timer_warnings = _evaluate(
            elements, nets, rules, observed_contacts, time_s, previous)
        if (next_outputs, next_relays) == (outputs, relays):
            break
        if (next_outputs, next_relays) in seen:
            break
        seen.add((next_outputs, next_relays))
        outputs, relays = next_outputs, next_relays
    else:
        # Loop budget was reached without convergence.
        next_outputs, next_relays = None, None
    if (next_outputs, next_relays) != (outputs, relays):
        warnings.add('电路控制回路没有稳定状态，输出关闭、继电器恢复释放状态。请检查自锁与反馈接线')
        outputs, relays, started = (), (), {}
        nets = Nets([*fixed_connections, *_active_connections(outputs, relays, changeovers)], powered_sources)
        states = {nid: {name: {**state, 'condition': False, 'energized': False, 'due_s': None, 'next_energized': None}
                        for name, state in channels.items()} for nid, channels in states.items()}
    else:
        warnings.update(timer_warnings)
        if time_s is not None:
            started['settled_topology'] = outputs, relays
    warnings.update(f'电源 {nid} 的正负端在同一电气节点（短接），该电源不参与驱动' for nid in shorted)
    warnings.update(f'电源 {nid} 与其他电源反极性并接，该电源不参与驱动' for nid in conflicting)
    connected = {terminal for wire in wires for terminal in wire}
    loads, load_state, draw_by_source = _load_results(
        elements, connected, nets, {kind: value['name'] for kind, value in definitions.items()})
    controller = {nid: {'input': nets.source(nid, 'dc_plus', 'dc_minus') is not None,
                        'action': params.get('action', 'make_water'),
                        'outputs_on': [output for owner, output, _ in outputs if owner == nid]}
                  for nid, (kind, params) in elements.items() if kind == 'controller'}
    status = {}
    for nid, (kind, params) in elements.items():
        if kind == 'power':
            limit = params.get('max_a', 2.0)
            status[nid] = {'kind': kind, 'powered': nid in powered_sources and nid not in (nets.shorted | nets.conflicting),
                           'limit_a': limit if number(limit) and limit >= 0 else None}
        elif kind == 'controller':
            board = controller[nid]
            status[nid] = {'kind': kind, 'powered': board['input'],
                           'outputs': {channel: channel in board['outputs_on'] for channel in BOARD_OUTPUTS}}
        elif kind == 'relay':
            status[nid] = {'kind': kind, 'coil': nets.source(nid, 'c_plus', 'c_minus') is not None,
                           'contact': 'no' if nid in relays else 'open'}
        elif kind in ('programmable_relay', 'yyc_2s'):
            status[nid] = {'kind': kind, 'powered': nets.source(nid, 'dc_plus', 'dc_minus') is not None,
                           'signal': nets.source(nid, 'i_plus', 'i_minus') is not None,
                           'contact': 'no' if nid in relays else ('nc' if kind == 'yyc_2s' else 'open')}
    for load in loads:
        controlled = bool(sources and load['wired'])
        status[load['id']] = {'kind': load['comp_id'], 'powered': load['powered'] if controlled else None,
                              'circuit_controlled': controlled}
    pending = [state['due_s'] for rules_at in states.values() for state in rules_at.values() if state['due_s'] is not None]
    capacity = _supply_capacity(nets.supply_groups, draw_by_source, elements, warnings)
    limits = [group['limit_a'] for group in capacity]
    return {'loads': loads, 'load_state': load_state, 'relay_closed': {nid: nid in relays for nid in relay_ids},
            'controller': controller, 'sources': sources, 'rule_states': states, 'warnings': sorted(warnings),
            'electrical_status': status,
            'timer_started': started, 'next_timer_s': min(pending, default=None),
            'total_current_a': round(sum(draw_by_source.values()), 6),
            'supply_max_a': sum(limits) if limits and all(limit is not None for limit in limits) else None,
            'supply_capacity': capacity}
