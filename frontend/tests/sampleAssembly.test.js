import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildAssembly, edgeId, makeAssembly, simulationGraph } from '../src/assembly.js'
import { defaultGraph } from '../src/defaultGraph.js'

test('the five-stage built-in cabinet has room for every tube and service volume', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
  const graph = defaultGraph()
  for (const node of graph.nodes) node.data.compDef = catalog.components.find(part => part.id === node.data.compId)

  const scene = buildAssembly(graph.nodes, graph.edges, makeAssembly(graph.nodes, true))
  const waterRoutes = Object.values(scene.routes)

  assert.equal(waterRoutes.length, 17)
  assert.equal(scene.wires.length, 10)
  assert.equal(scene.items.length, graph.nodes.length)
  assert.equal(scene.byId.n14.countertop, true)
  assert.ok(Math.abs(scene.byId.n14.placement.position[1] + scene.byId.n14.spec.mountingHeight - 650) < 1e-9)
  assert.deepEqual(scene.diagnostics, [])
  assert.ok(waterRoutes.every(route => route.valid && route.cutLength > route.length))
})

test('cabinet obstructions survive loading and block a route and an intersecting component', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
  const compDef = catalog.components.find(part => part.id === 'union')
  const nodes = ['a', 'b'].map(id => ({ id, data: { compId: 'union', params: {}, compDef } }))
  const link = { id: 'a-b', source: 'a', sourceHandle: 'out', target: 'b', targetHandle: 'in' }
  const placements = { a: { position: [-150, 100, 0] }, b: { position: [130, 100, 0] } }
  assert.equal(buildAssembly(nodes, [link], makeAssembly(nodes, false, { placements })).routes[link.id].valid, true)

  const obstructions = [{ id: 'sink', name: '水槽占位', size: [50, 650, 520], position: [0, 0, 0] },
    { id: 'drain', name: '下水管占位', size: [30, 30, 30], position: [130, 100, 0] }]
  const reloaded = makeAssembly(nodes, false, JSON.parse(JSON.stringify({ placements, obstructions })))
  const scene = buildAssembly(nodes, [link], reloaded)
  assert.equal(scene.obstructions.length, 2)
  assert.equal(scene.routes[link.id].valid, false)
  assert.ok(scene.diagnostics.some(issue => issue.id === 'b' && issue.message.includes('下水管占位')))
})

test('the assembly exports physical tube size and endpoint elevation to the hydraulic graph', () => {
  const edge = { from_node: 'a', from_port: 'out', to_node: 'b', to_port: 'in' }
  const route = {
    valid: true, cutLength: 480, profile: { outerDiameter: 6.35, innerDiameter: 4.318 },
    start: { position: [0, 40, 0] }, end: { position: [0, 120, 0] },
  }
  const graph = simulationGraph({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [edge] }, {
    [edgeId('a', 'out', 'b', 'in')]: route,
  })
  assert.equal(graph.nodes[2].params.length_m, 0.48)
  assert.equal(graph.nodes[2].params.inner_diameter_mm, 4.318)
  assert.equal(graph.nodes[2].params.elevation_change_mm, 80)
  assert.equal(graph.edges.length, 2)
})
