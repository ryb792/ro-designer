// 内置示例：典型五级有桶 RO 机（与 tests/test_typical.py 同一条水路）
export function defaultGraph() {
  const N = (id, component_id, params, x, y) => ({
    id, type: 'comp', position: { x, y },
    data: { compId: component_id, params: { ...params } },
  })
  const nodes = [
    N('n1', 'inlet', { p_in: 2.5, tds_in: 300 }, 20, 130),
    N('n2', 'pp', {}, 150, 130),
    N('n3', 'udf', {}, 280, 130),
    N('n4', 'cto', {}, 410, 130),
    N('n5', 'low_switch', { p_off: 0.5, p_on: 0.8 }, 540, 130),
    N('n20', 'solenoid_inlet', {}, 670, 130),
    N('n6', 'pump', { h0: 8, q_work: 0.6, p_work: 5.0, current_a: 1.5 }, 800, 130),
    N('n7', 'ro_mem', { gpd: 75, p_test: 4.14, rejection: 97 }, 950, 120),
    N('n8', 'check_valve', {}, 1130, 220),
    N('n9', 'high_switch', { p_off: 2.5, p_on: 2.0, contact_now: 'closed' }, 1280, 220),
    N('n10', 'tee', {}, 1430, 215),
    N('n11', 'ball_valve', {}, 1580, 130),
    N('n12', 'tank', { mode: 'charging', p_now: 2.2 }, 1720, 120),
    N('n13', 't33', {}, 1580, 310),
    N('n14', 'faucet', { open_pct: 0 }, 1720, 310),
    N('n22', 'tee', {}, 1130, 400),
    N('n15', 'ratio_valve', {}, 1280, 400),
    N('n21', 'flush_kit', { current_a: 0.3 }, 1280, 510),
    N('waste-join', 'tee', {}, 1460, 423),
    N('drain', 'drain_outlet', {}, 1630, 470),
    N('n17', 'power', { max_a: 2.0 }, 30, 470),
    N('n16', 'controller', { action: 'make_water' }, 190, 470),
    N('n18', 'bracket', {}, 400, 470),
  ]
  const E = (s, sp, t, tp) => ({
    id: `e-${s}-${sp}-${t}-${tp}`,
    source: s, sourceHandle: sp, target: t, targetHandle: tp,
  })
  const water = [
    E('n1', 'out', 'n2', 'in'), E('n2', 'out', 'n3', 'in'), E('n3', 'out', 'n4', 'in'),
    E('n4', 'out', 'n5', 'in'), E('n5', 'out', 'n20', 'in'), E('n20', 'out', 'n6', 'in'),
    E('n6', 'out', 'n7', 'in'),
    E('n7', 'perm', 'n8', 'in'), E('n8', 'out', 'n9', 'in'), E('n9', 'out', 'n10', 'p1'),
    E('n10', 'p2', 'n11', 'in'), E('n11', 'out', 'n12', 'in'),
    E('n10', 'p3', 'n13', 'in'), E('n13', 'out', 'n14', 'in'),
    E('n7', 'conc', 'n22', 'p1'), E('n22', 'p2', 'n15', 'in'), E('n22', 'p3', 'n21', 'in'),
    E('n15', 'out', 'waste-join', 'p1'), E('n21', 'out', 'waste-join', 'p3'),
    E('waste-join', 'p2', 'drain', 'in'),
  ]
  const wires = [
    E('n17', 'e_plus', 'n16', 'dc_plus'),
    E('n16', 'dc_minus', 'n17', 'e_minus'),
    E('n16', 'o_pump_p', 'n5', 'e1'),
    E('n5', 'e2', 'n9', 'e1'),
    E('n9', 'e2', 'n6', 'e_plus'),
    E('n6', 'e_minus', 'n17', 'e_minus'),
    E('n16', 'o_inlet_p', 'n20', 'e_plus'),
    E('n20', 'e_minus', 'n17', 'e_minus'),
    E('n16', 'o_flush_p', 'n21', 'e_plus'),
    E('n21', 'e_minus', 'n17', 'e_minus'),
  ]
  const edges = [...water, ...wires.map(w => ({
    ...w, type: 'default',
    style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
    data: { elec: true },
  }))]
  return { nodes, edges }
}
