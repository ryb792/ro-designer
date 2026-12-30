import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildAssembly, edgeId, makeAssembly, simulationGraph } from '../src/assembly.js'
import { defaultGraph } from '../src/defaultGraph.js'
import { createTubeLock } from '../src/routing3d.js'

test('the five-stage built-in cabinet has room for every tube and service volume', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
  const graph = defaultGraph()
  for (const node of graph.nodes) node.data.compDef = catalog.components.find(part => part.id === node.data.compId)

  const scene = buildAssembly(graph.nodes, graph.edges, makeAssembly(graph.nodes, true))
  const waterRoutes = Object.values(scene.routes)

  assert.equal(waterRoutes.length, 20)
  assert.equal(scene.wires.length, 10)
  assert.equal(scene.items.length, graph.nodes.length)
  assert.equal(scene.byId.n14.countertop, true)
  assert.ok(Math.abs(scene.byId.n14.placement.position[1] + scene.byId.n14.spec.mountingHeight - 650) < 1e-9)
  assert.deepEqual(scene.diagnostics, [])
  assert.ok(waterRoutes.every(route => route.valid && route.cutLength > route.length))
  assert.equal(scene.byId.drain.spec.ports.in.outerDiameter, 6.35)
  assert.deepEqual(waterRoutes.filter(route => route.edge.target === 'waste-join' || route.edge.target === 'drain')
    .map(route => [route.edge.source, route.edge.target]), [
    ['n15', 'waste-join'], ['n21', 'waste-join'], ['waste-join', 'drain'],
  ])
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

test('a missing physical port leaves an invalid route for the assembly simulation guard', () => {
  const { nodes, edges, assembly } = crossingRoutes()
  const [edge] = edges
  const missing = { ...edge, targetHandle: 'deleted-port' }
  const scene = buildAssembly(nodes, [missing], assembly)
  const route = scene.routes[edge.id]
  assert.equal(route.valid, false)
  assert.equal(route.end.id, missing.targetHandle)
  assert.deepEqual(route.points, [])
  assert.match(scene.diagnostics[0].message, /端口不存在/)
})

function crossingRoutes() {
  const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
  const compDef = catalog.components.find(part => part.id === 'union')
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, data: { compId: 'union', params: {}, compDef } }))
  const placements = {
    a: { position: [-165, 100, 0] }, b: { position: [165, 100, 0] },
    c: { position: [0, 100, -160], rotation: [0, -90, 0] },
    d: { position: [0, 100, 160], rotation: [0, -90, 0] },
  }
  const edges = [['a', 'b'], ['c', 'd']].map(([source, target]) =>
    ({ id: `${source}-${target}`, source, target, sourceHandle: 'out', targetHandle: 'in' }))
  return { nodes, edges, assembly: makeAssembly(nodes, false, { placements }) }
}

test('locked tube retains its shape and length through JSON, layout edits and restoration', () => {
  const { nodes, edges, assembly } = crossingRoutes()
  const [edge] = edges
  const original = buildAssembly(nodes, [edge], assembly).routes[edge.id]
  assembly.tubes[edge.id] = { lock: createTubeLock(original) }
  const saved = makeAssembly(nodes, false, JSON.parse(JSON.stringify(assembly)))
  assert.equal(buildAssembly(nodes, [edge], saved).routes[edge.id].valid, true)

  saved.placements.b = { ...saved.placements.b, position: [180, 100, 0] }
  const moved = buildAssembly(nodes, [edge], saved)
  assert.equal(moved.routes[edge.id].locked, true)
  assert.equal(moved.routes[edge.id].valid, false)
  assert.equal(moved.routes[edge.id].cutLength, original.cutLength)
  assert.deepEqual(moved.routes[edge.id].points, original.points)
  assert.ok(moved.diagnostics.some(issue => issue.id === edge.id && issue.message.includes('已锁定管路待复核')))

  saved.placements.b = assembly.placements.b
  const restored = buildAssembly(nodes, [edge], saved).routes[edge.id]
  assert.equal(restored.valid, true)
  assert.equal(restored.cutLength, original.cutLength)

  saved.placements.b = { ...saved.placements.b, position: [180, 100, 0] }
  delete saved.tubes[edge.id].lock
  const unlocked = buildAssembly(nodes, [edge], saved).routes[edge.id]
  assert.equal(unlocked.valid, true)
  assert.equal(unlocked.cutLength, original.cutLength + 15)
})

test('locked routes reserve their geometry before earlier automatic routes', () => {
  const { nodes, edges, assembly } = crossingRoutes()
  const [automatic, fixed] = edges
  const originalAuto = buildAssembly(nodes, [automatic], assembly).routes[automatic.id]
  const originalFixed = buildAssembly(nodes, [fixed], assembly).routes[fixed.id]
  assert.ok(originalAuto.valid && originalFixed.valid)
  assembly.tubes[fixed.id] = { lock: createTubeLock(originalFixed) }

  const { routes } = buildAssembly(nodes, edges, assembly)
  assert.equal(routes[fixed.id].valid, true)
  assert.deepEqual(routes[fixed.id].points, originalFixed.points)
  assert.ok(!routes[automatic.id].valid || routes[automatic.id].cutLength > originalAuto.cutLength)

  assembly.tubes[automatic.id] = { lock: createTubeLock(originalAuto) }
  const conflicts = buildAssembly(nodes, edges, assembly).routes
  assert.equal(conflicts[fixed.id].valid, false)
  assert.equal(conflicts[automatic.id].valid, false)
  assert.equal(conflicts[fixed.id].cutLength, originalFixed.cutLength)
  assert.equal(conflicts[automatic.id].cutLength, originalAuto.cutLength)
})

test('manual waypoints reserve their route before automatic routing, independent of edge order', () => {
  const { nodes, edges, assembly } = crossingRoutes()
  const [automatic, manual] = edges
  const original = buildAssembly(nodes, [manual], assembly).routes[manual.id]
  const autoLength = buildAssembly(nodes, [automatic], assembly).routes[automatic.id].cutLength
  const midpoint = original.start.position.map((value, axis) => (value + original.end.position[axis]) / 2)
  assembly.tubes[manual.id] = { waypoints: [midpoint] }
  assembly.routeOrder = [automatic.id]

  for (const order of [edges, [...edges].reverse()]) {
    const { routes, diagnostics } = buildAssembly(nodes, order, assembly)
    assert.deepEqual(diagnostics, [])
    assert.deepEqual(routes[manual.id].points, original.points)
    assert.equal(routes[manual.id].cutLength, original.cutLength)
    assert.ok(routes[automatic.id].cutLength > autoLength)
  }
})

test('service space reroutes an unrelated tube and flags a locked tube without changing it', () => {
  const nodes = [['left', 'union'], ['right', 'union'], ['filter', 'pp']].map(([id, compId]) => ({ id, data: { compId, params: {} } }))
  const id = edgeId('left', 'out', 'right', 'in')
  const edges = [{ id, source: 'left', sourceHandle: 'out', target: 'right', targetHandle: 'in' }]
  const assembly = makeAssembly(nodes, false, { placements: { left: { position: [-200, 6, 0] },
    right: { position: [200, 6, 0] }, filter: { position: [0, 36, 0] } } })
  const current = buildAssembly(nodes, edges, assembly)
  const straight = current.routes[id]
  assert(straight.valid)
  assert.ok(current.diagnostics.some(issue => issue.kind === 'service-tube' && issue.id === 'filter' && issue.otherId === id))
  const reserved = makeAssembly(nodes, false, { ...assembly, reserveServiceSpace: true })
  const detour = buildAssembly(nodes, edges, reserved)
  assert.deepEqual(detour.diagnostics, [])
  assert(detour.routes[id].cutLength > straight.cutLength)
  reserved.tubes[id] = { lock: createTubeLock(straight) }
  const withLock = buildAssembly(nodes, edges, reserved)
  assert(withLock.routes[id].valid)
  assert.deepEqual(withLock.routes[id].points, straight.points)
  assert.equal(withLock.routes[id].cutLength, straight.cutLength)
  assert.equal(withLock.diagnostics[0].kind, 'service-tube')
})
