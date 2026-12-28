import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildAssembly, makeAssembly } from '../src/assembly.js'
import { planAutomaticAssembly } from '../src/autoPlacement.js'
import { createTubeLock } from '../src/routing3d.js'

const { components } = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
const definitions = new Map(components.map(component => [component.id, component]))
const node = (id, type, params = {}) => ({ id, data: { compId: type, params, compDef: definitions.get(type) } })
const edge = (source, target, sourceHandle = 'out', targetHandle = 'in') => ({
  id: `${source}:${sourceHandle}:${target}:${targetHandle}`, source, target, sourceHandle, targetHandle,
})

test('arbitrary-ID branched water graph fits its cabinet and uses valid physical routes', () => {
  const nodes = [node('input', 'inlet'), node('fork', 'tee'), node('left-load', 'union'), node('side-load', 'union')]
  const edges = [edge('input', 'fork', 'out', 'p1'), edge('fork', 'left-load', 'p2'), edge('fork', 'side-load', 'p3')]
  const placements = Object.fromEntries(nodes.map(({ id }) => [id, { position: [0, 100, 0] }]))
  const assembly = makeAssembly(nodes, false, { placements, cabinet: { width: 590, height: 420, depth: 440 } })
  const before = structuredClone(assembly)
  const result = planAutomaticAssembly(nodes, edges, assembly)
  assert.deepEqual(assembly, before)
  assert.equal(result.metrics.feasible, true, JSON.stringify(result.diagnostics))
  assert.equal(result.metrics.validRoutes, 3)
  assert.equal(result.metrics.collisionCount, 0)
  assert.equal(result.baselineMetrics.feasible, false)
  assert.equal(result.metrics.invalidRoutes, 0)
  const scene = buildAssembly(nodes, edges, result.assembly)
  assert.deepEqual(scene.diagnostics, [])
  assert(Object.values(scene.routes).every(route => route.minBendRadius === 25.4 && route.cutLength > route.length))
  assert.deepEqual(result, structuredClone(result))
  assert.deepEqual(result, planAutomaticAssembly(nodes, edges, assembly))
})

test('keeping service clearance avoids floor-bound filter placements and preserves countertop mount', () => {
  const nodes = [node('source', 'inlet'), node('housing-1', 'pp'), node('housing-2', 'cto'), node('spout', 'faucet')]
  const edges = nodes.slice(1).map((target, index) => edge(nodes[index].id, target.id))
  const assembly = makeAssembly(nodes, false, { placements: { 'housing-1': { position: [0, 0, 0] },
    'housing-2': { position: [0, 0, 0] }, spout: { mount: 'countertop' } } })
  const result = planAutomaticAssembly(nodes, edges, assembly)
  const scene = buildAssembly(nodes, edges, result.assembly)
  assert.equal(result.metrics.clearanceCount, 0, JSON.stringify(result.diagnostics))
  assert.equal(result.metrics.collisionCount, 0)
  assert.equal(result.metrics.validRoutes, 3, JSON.stringify(result.diagnostics))
  assert(scene.byId['housing-1'].placement.position[1] >= 34.8)
  assert(scene.byId['housing-2'].placement.position[1] >= 34.8)
  assert.equal(scene.byId.spout.countertop, true)
})

test('pin and locked end placements stay exact, including original lock settings and cut length', () => {
  const nodes = [node('lock-a', 'union'), node('lock-b', 'union'), node('supply', 'inlet'), node('pinned', 'union'), node('free', 'union')]
  const lockedEdge = edge('lock-a', 'lock-b')
  const edges = [lockedEdge, edge('supply', 'pinned'), edge('pinned', 'free')]
  const placements = { 'lock-a': { position: [-160, 120, -90], name: '装配位置', rotation: [0, 0, 0] },
    'lock-b': { position: [160, 120, -90] }, pinned: { position: [0, 68, 130] }, supply: { position: [0, 68, 130] },
    free: { position: [0, 68, 130] } }
  const assembly = makeAssembly(nodes, false, { placements })
  const locked = buildAssembly(nodes, [lockedEdge], assembly).routes[lockedEdge.id]
  assembly.tubes[lockedEdge.id] = { profile: 'quarter', waypoints: [], lock: createTubeLock(locked) }
  assert(assembly.tubes[lockedEdge.id].lock)
  const plan = planAutomaticAssembly(nodes, edges, assembly, { fixedIds: ['pinned'], keepManualWaypoints: false })
  for (const id of ['lock-a', 'lock-b', 'pinned']) {
    assert.deepEqual(plan.assembly.placements[id], assembly.placements[id])
  }
  assert.deepEqual(plan.assembly.tubes[lockedEdge.id], assembly.tubes[lockedEdge.id])
  const restored = buildAssembly(nodes, edges, plan.assembly).routes[lockedEdge.id]
  assert.equal(restored.valid, true)
  assert.equal(restored.locked, true)
  assert.deepEqual(restored.points, locked.points)
  assert.equal(restored.cutLength, locked.cutLength)
  assert.equal(plan.metrics.invalidLocks, 0)
  assert.equal(plan.metrics.validRoutes, 3, JSON.stringify(plan.diagnostics))
})

test('small cabinets and incompatible fittings are reported as unresolved geometry', () => {
  const nodes = [node('trunk', 'reducing_tee'), node('target', 'union'), node('oversized', 'pipe', { length_m: 2 })]
  const edges = [edge('trunk', 'target', 'p1')]
  const assembly = makeAssembly(nodes, false, { cabinet: { width: 250, height: 160, depth: 250 } })
  const result = planAutomaticAssembly(nodes, edges, assembly)
  assert.equal(result.metrics.feasible, false)
  assert(result.metrics.collisionCount > 0)
  assert(result.diagnostics.some(issue => issue.id === 'oversized' && issue.message.includes('超出柜内净空')))
  assert(result.diagnostics.some(issue => issue.id === edges[0].id && issue.message.includes('外径不匹配')))
})

test('an existing invalid lock remains intact when a smaller cabinet requires review', () => {
  const nodes = [node('left', 'union'), node('right', 'union')]
  const edges = [edge('left', 'right')]
  const assembly = makeAssembly(nodes, false, { placements: { left: { position: [-150, 110, 0] }, right: { position: [150, 110, 0] } } })
  const route = buildAssembly(nodes, edges, assembly).routes[edges[0].id]
  assembly.tubes[edges[0].id] = { lock: createTubeLock(route) }
  assembly.cabinet.width = 240
  const plan = planAutomaticAssembly(nodes, edges, assembly)
  assert.equal(plan.metrics.invalidLocks, 1)
  assert.deepEqual(plan.assembly.placements, assembly.placements)
  assert.deepEqual(plan.assembly.tubes, assembly.tubes)
  assert.equal(plan.metrics.feasible, false)
  assert(plan.diagnostics.some(issue => issue.message.includes('已锁定管路待复核')))
})

test('cabinet utility defaults respect a manually fixed inlet and use the floor by the rear wall', () => {
  const nodes = [node('measured-inlet', 'inlet'), node('drain', 'drain_outlet')]
  const cabinet = { width: 630, height: 540, depth: 420 }
  const assembly = makeAssembly(nodes, false, { cabinet, placements: {
    'measured-inlet': { position: [50, 205, -95], rotation: [0, 0, 0], pinned: true },
  } })
  const plan = planAutomaticAssembly(nodes, [], assembly)
  assert(plan.metrics.feasible)
  assert.deepEqual(plan.assembly.placements['measured-inlet'], assembly.placements['measured-inlet'])
  assert.deepEqual(plan.assembly.placements.drain.position, [0, 0, -172])
})
