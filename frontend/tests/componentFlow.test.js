import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { getComponentFlow } from '../src/componentFlow.js'

const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
const components = new Map(catalog.components.map(component => [component.id, component]))
const flow = id => getComponentFlow(components.get(id))

test('one-way water fittings and powered components use catalog water ports', () => {
  for (const id of ['regulator', 'pp', 'udf', 'cto', 'uf', 't33', 'pump', 'check_valve',
    'solenoid_inlet', 'flush_valve_2way', 'inline_restrictor', 'ratio_valve', 'flush_kit']) {
    assert.deepEqual(flow(id).map(({ from, to }) => [from, to]), [['in', 'out']], id)
  }
})

test('the RO membrane has distinct labeled product and concentrate paths', () => {
  assert.deepEqual(flow('ro_mem'), [
    { from: 'in', to: 'perm', label: '进水 → 纯水' },
    { from: 'in', to: 'conc', label: '进水 → 浓水' },
  ])
})

test('one-sided markers distinguish a source outlet from terminal inlets', () => {
  assert.deepEqual(flow('inlet'), [{ from: null, to: 'out', label: '出' }])
  for (const id of ['faucet', 'drain_saddle', 'drain_outlet']) {
    assert.deepEqual(flow(id).map(({ from, to }) => [from, to]), [['in', null]], id)
  }
})

test('bidirectional hardware remains unmarked even when its port is named in or out', () => {
  for (const id of ['tank', 'tee', 'reducing_tee', 'elbow', 'union', 'bulkhead_union',
    'reducer', 'ball_valve', 'pipe', 'gauge', 'tds_probe', 'high_switch', 'low_switch',
    'controller', 'power', 'relay', 'bracket', 'mounting_clip', 'unknown']) {
    assert.deepEqual(flow(id), [], id)
  }
})
