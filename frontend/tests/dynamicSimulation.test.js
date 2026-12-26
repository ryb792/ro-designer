import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaultDynamicConfig, dynamicCsv, dynamicPreset, dynamicRequest, dynamicTargets } from '../src/dynamicSimulation.js'

const lib = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf-8'))
const node = (id, component_id, params = {}) => ({ id, component_id, params })
const graph = {
  nodes: [node('tank', 'tank', { capacity_l: 10, p_pre: 0.45 }),
    node('hp', 'high_switch', { contact_now: 'open', p_off: 2.65 }),
    node('lp', 'low_switch'), node('tap', 'faucet', { open_pct: 80 }), node('valve', 'flush_valve_2way')],
  edges: [],
}

test('dynamic presets retain graph parameters and target existing components', () => {
  const before = JSON.stringify(graph)
  const targets = dynamicTargets(graph, lib)
  const fill = dynamicRequest(dynamicPreset('fill', targets), targets)
  assert.equal(fill.initial_state.volume_l, 0)
  assert.equal(fill.initial_state.capacity_l, 10)
  assert.equal(fill.initial_state.precharge_bar, 0.45)
  assert.equal(fill.initial_state.contacts.hp, true)
  assert.equal(fill.initial_state.contacts.lp, null)
  assert.equal(fill.initial_state.tds_ppm, null)
  assert.deepEqual(fill.events, [
    { time_s: 0, component_id: 'tap', parameter: 'open_pct', value: 0 },
    { time_s: 0, component_id: 'valve', parameter: 'open', value: false },
  ])
  const draw = dynamicRequest(dynamicPreset('draw', targets), targets)
  assert.equal(draw.initial_state.pressure_bar, 2.65)
  const tap = draw.events.filter(event => event.component_id === 'tap')
  assert.deepEqual(tap.map(event => event.value), [0, 100, 0])
  assert.ok(tap[1].time_s < tap[2].time_s)
  assert.equal(JSON.stringify(graph), before)
})

test('pure flush presets follow the actual timer or controller connection', () => {
  let targets = dynamicTargets(graph, lib)
  const preset = dynamicPreset('flush', targets)
  preset.events[2].repeat_interval_s = '60'
  const flush = dynamicRequest(preset, targets)
  assert.ok(flush.events.some(row => row.component_id === 'valve' && row.value === true && row.repeat_interval_s === 60))
  const wired = {
    nodes: [...graph.nodes, node('pcb', 'controller', { action: 'standby' })],
    edges: [{ from_node: 'pcb', from_port: 'o_flush_p', to_node: 'valve', to_port: 'e_plus' }],
  }
  targets = dynamicTargets(wired, lib)
  const controlled = dynamicRequest(dynamicPreset('flush', targets), targets)
  assert.deepEqual(controlled.events.filter(row => row.parameter === 'action').map(row => [row.component_id, row.value]),
    [['pcb', 'pure_flush'], ['pcb', 'standby']])
  assert.ok(controlled.events.every(row => row.component_id !== 'valve'))
  const current = defaultDynamicConfig(targets)
  current.contacts.hp = ''
  assert.equal(dynamicRequest(current, targets).initial_state.contacts.hp, null)
})

test('dynamic exports preserve sample times, discontinuities, unknowns and signed flow', () => {
  const sample = { time_s: 23.123456789, tank_volume_l: 0.5, tank_pressure_bar: 0.7, tank_tds_ppm: null,
    tank_salt_mg: null, flows_lmin: { tank: -0.5 }, pumps: { pump: true }, switches: { hp: { contact: true } } }
  const result = { mode: 'assembly', status: 'cancelled', elapsed_s: sample.time_s, duration_s: 100,
    samples: [{ ...sample, phase: 'before' }, { ...sample, phase: 'after', pumps: { pump: false } }],
    events: [{ time_s: sample.time_s, kind: 'pump_stop', component_id: '=pump', before: true, after: false }],
    totals: { first_full_s: null, inlet_l: 0.5 }, input_fingerprint: 'abc' }
  const series = dynamicCsv(result, 'timeseries')
  assert.ok(series.startsWith('\uFEFF'))
  assert.match(series, /"23\.123456789","切换前","0\.5","0\.7","","","","-0\.5"/)
  assert.match(series, /"23\.123456789","切换后"/)
  assert.ok(dynamicCsv(result, 'events', new Map([['=pump', '泵 "A"']])).includes(`"'=pump","泵 ""A"""`))
  const summary = dynamicCsv(result, 'summary')
  assert.match(summary, /"状态","已取消",""/)
  assert.match(summary, /"首次充满","","s"/)
  assert.match(summary, /"方案与设置指纹","abc",""/)
})
