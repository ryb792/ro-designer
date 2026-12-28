import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultGraph } from '../src/defaultGraph.js'
import { referencePlacementSeed } from '../src/referencePlacementSeed.js'
import { samplePlacements } from '../src/sampleAssembly.js'

test('reference positions match by plumbing topology with new project IDs', () => {
  const { nodes, edges } = defaultGraph()
  const rename = id => `work-${id}`
  const renamed = nodes.map(node => ({ ...node, id: rename(node.id) })).reverse()
  const connected = edges.map(edge => ({ ...edge, source: rename(edge.source), target: rename(edge.target) })).reverse()
  const placed = referencePlacementSeed(renamed, connected)
  assert.equal(Object.keys(placed).length, nodes.length)
  assert.deepEqual(placed[rename('n7')], samplePlacements.n7)
  assert.deepEqual(placed[rename('n14')], samplePlacements.n14)
  assert.equal(referencePlacementSeed(renamed, connected.filter(edge => edge.source !== rename('n7'))), null)
})
