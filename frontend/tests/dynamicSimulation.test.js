import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  defaultDynamicConfig, dynamicCsv, dynamicPreset, dynamicRequest, dynamicTargets, qualityFlushTarget, qualityScenario,
} from '../src/dynamicSimulation.js'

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

test('relay-wired valves remain under electrical control in quality comparisons', () => {
  const wired = { nodes: [...graph.nodes, node('timer', 'yyc_2s'), node('bypass', 'flush_kit')],
    edges: ['valve', 'bypass'].map(id => ({ from_node: 'timer', from_port: 'no', to_node: id, to_port: 'e_plus' })) }
  const targets = dynamicTargets(wired, lib)
  assert.equal(targets.wiredPureFlush, true)
  assert.equal(qualityFlushTarget(targets), null)
  const config = defaultDynamicConfig(targets)
  assert.equal(qualityScenario('preflush', config, targets), config)
  assert(qualityScenario('draw', config, targets).events.every(row => row.component_id === 'tap'))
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

test('quality presets schedule distinct pure water scenarios without changing legacy dynamic input', () => {
  const targets = dynamicTargets(graph, lib)
  const config = defaultDynamicConfig(targets)
  assert.equal(dynamicRequest(config, targets).quality, undefined)
  config.quality.idle_s = '3600'
  config.quality.draw_rated_lmin = '0.7'
  const preflush = dynamicRequest(qualityScenario('preflush', config, targets), targets)
  assert.equal(preflush.quality.idle_s, 3600)
  assert.equal(preflush.quality.faucet_id, 'tap')
  assert.equal(preflush.quality.initial_product_tds_ppm, undefined)
  assert(preflush.events.some(row => row.time_s === 0 && row.component_id === 'valve' && row.value === true))
  assert(preflush.events.some(row => row.time_s === 20 && row.component_id === 'tap' && row.value === 100))
  assert(preflush.events.some(row => row.time_s === 0 && row.parameter === 'q_rated' && row.value === 0.7))
  const overlap = dynamicRequest(qualityScenario('overlap', config, targets), targets)
  assert(overlap.events.some(row => row.time_s === 0 && row.component_id === 'tap' && row.value === 100))
  const explicit = { ...config, quality: { ...config.quality, enabled: true },
    events: [{ time_s: '0', component_id: 'tap', parameter: 'q_rated', value: '0.8', repeat_interval_s: '' }] }
  assert.deepEqual(dynamicRequest(explicit, targets).events.map(row => row.value), [0.8])
})

test('water quality exports keep a zero concentration distinct from an unknown reading', () => {
  const result = { samples: [{ time_s: 0, quality: { faucet_tds_ppm: null, permeate_tds_ppm: 0, faucet_flow_lmin: 0 } }],
    quality: { first_cup_l: 0.25, first_cup_complete: false, first_cup_avg_tds_ppm: 0 } }
  const series = dynamicCsv(result, 'timeseries')
  assert.match(series, /"取水 TDS \(ppm\)","膜纯水侧 TDS \(ppm\)"/)
  assert.match(series.trimEnd().split('\r\n')[1], /"","0","","","0","",""$/)
  assert.match(dynamicCsv(result, 'summary'), /"首杯平均 TDS","0","ppm"/)
})

test('circuit exports distinguish DC supply, board outputs, input signal and actual relay contact', () => {
  const result = { samples: [
    { time_s: 0, electrical_status: { board: { powered: true, outputs: { o_pump: false } },
      timer: { powered: true, signal: false, contact: 'nc' } } },
    { time_s: 1, electrical_status: { board: { powered: true, outputs: { o_pump: true } },
      timer: { powered: true, signal: true, contact: 'no' } } },
  ], events: [{ time_s: 1, kind: 'electrical_signal_change', component_id: 'timer', before: false, after: true }] }
  const [head, released, energized] = dynamicCsv(result, 'timeseries').split('\r\n')
  assert.match(head, /"board 供电 \(1=通电\)","board 泵输出 \(1=开启\)","timer 供电 \(1=通电\)","timer IN 信号 \(1=有效\)","timer 触点"$/)
  assert.match(released, /"1","0","1","0","COM → NC"$/)
  assert.match(energized, /"1","1","1","1","COM → NO"$/)
  assert.match(dynamicCsv(result, 'events'), /"输入信号切换","timer"/)
})
