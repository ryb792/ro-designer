import test from 'node:test'
import assert from 'node:assert/strict'
import { assemblyEdgePaths, playbackMarks, playableSimulationRun, sampleForPlayback, schematicEdgeFlows }
  from '../src/schematicPlayback.js'
import { edgeId } from '../src/assembly.js'

const node = (id, params = {}) => ({ id, component_id: 'pipe', params })
const link = (from_node, from_port, to_node, to_port) => ({ from_node, from_port, to_node, to_port })
const direct = edgeId('a', 'out', 'b', 'in')
const logical = { nodes: [node('a'), node('b')], edges: [link('a', 'out', 'b', 'in')] }
const expanded = { nodes: [...logical.nodes, node('virtual', { assembly_route: true })],
  edges: [link('a', 'out', 'virtual', 'in'), link('virtual', 'out', 'b', 'in')] }

test('schematic playback preserves measured reverse flow and omits missing, idle and electric edges', () => {
  const run = { kind: 'steady', result: { edge_flows_lmin: { a: -2, b: 1, c: 0, electric: 4 } } }
  const flows = schematicEdgeFlows(['a', 'b', 'c', 'unknown'].map(id => ({ id }))
    .concat({ id: 'electric', data: { elec: true } }), run)
  assert.deepEqual([...flows], [['a', -2], ['b', 1], ['c', 0]])
  assert.deepEqual([...playbackMarks(flows)], [['a', { direction: -1, speed: 1 }], ['b', { direction: 1, speed: 0.5 }]])
})

test('expanded pipes map to their original water link and preserve legacy signed samples', () => {
  const [split] = assemblyEdgePaths(expanded).values()
  const run = { kind: 'dynamic', mode: 'assembly', graph: expanded }
  const edges = [{ id: direct }]
  assert.equal(schematicEdgeFlows(edges, run, { edge_flows_lmin: { [split.inlet]: 0 },
    component_flows_lmin: { 'virtual:pipe': -0.2 } }).get(direct), 0)
  assert.equal(schematicEdgeFlows(edges, run, { component_flows_lmin: { 'virtual:pipe': -0.2 } }).get(direct), -0.2)
})

test('playback chooses matching runs and shows the after-event sample at the same timestamp', () => {
  const after = { time_s: 2, phase: 'after', edge_flows_lmin: { [direct]: -1 } }
  const samples = [{ time_s: 0, edge_flows_lmin: { [direct]: 0 } }, { time_s: 2, phase: 'before' }, after]
  const good = { id: 'matching', graph: logical, kind: 'dynamic', mode: 'schematic', result: { samples } }
  const stale = { ...good, id: 'stale', graph: { ...logical, nodes: [node('a', { edit: true }), node('b')] } }
  assert.equal(playableSimulationRun([stale, good], stale.id, logical, expanded), good)
  assert.strictEqual(sampleForPlayback(samples, 2), after)
  assert.strictEqual(sampleForPlayback(samples, 1.9), samples[0])
})
