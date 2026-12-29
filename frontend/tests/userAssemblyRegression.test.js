import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildAssembly, edgeId, makeAssembly } from '../src/assembly.js'
import { planAutomaticAssembly } from '../src/autoPlacement.js'

const { components } = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
const definitions = new Map(components.map(definition => [definition.id, definition]))

test('a 600 GPD under-sink design connects all fourteen pipes with rear utilities', () => {
  const nodes = ['inlet', 'regulator', 'pp', 'cto', 'low_switch', 'solenoid_inlet', 'pump', 'ro_mem',
    't33', 'faucet', 'drain_outlet', 'inline_restrictor', 'tee', 'high_switch', 'tank'].map(compId => ({
    id: compId, data: { compId, compDef: definitions.get(compId), params: compId === 'ro_mem' ? { gpd: 600 } : {} },
  }))
  const edges = [
    ['inlet', 'regulator'], ['regulator', 'pp'], ['pp', 'cto'], ['cto', 'low_switch'],
    ['low_switch', 'solenoid_inlet'], ['solenoid_inlet', 'pump'], ['pump', 'ro_mem'], ['t33', 'faucet'],
    ['ro_mem', 'inline_restrictor', 'conc'], ['inline_restrictor', 'drain_outlet'],
    ['ro_mem', 'high_switch', 'perm'], ['high_switch', 'tee', 'out', 'p1'], ['tee', 't33', 'p2'], ['tee', 'tank', 'p3'],
  ].map(([source, target, sourceHandle = 'out', targetHandle = 'in']) => ({
    id: edgeId(source, sourceHandle, target, targetHandle), source, target, sourceHandle, targetHandle,
  }))
  const assembly = makeAssembly(nodes, false, {
    cabinet: { width: 760, height: 650, depth: 520 }, placements: { faucet: { mount: 'countertop' } },
  })
  const original = structuredClone(assembly)
  const plan = planAutomaticAssembly(nodes, edges, assembly)
  assert.deepEqual(assembly, original, 'preview keeps the original scene untouched')
  assert.equal(plan.baselineMetrics.feasible, false)
  assert.equal(plan.metrics.validRoutes, 14, JSON.stringify(plan.diagnostics))
  assert.equal(plan.metrics.collisionCount, 0)
  assert.equal(plan.metrics.clearanceCount, 0)
  assert.equal(plan.metrics.feasible, true)

  const scene = buildAssembly(nodes, edges, plan.assembly)
  assert.deepEqual(scene.diagnostics, [])
  assert.equal(scene.byId.ro_mem.spec.size[0], 359)
  const { inlet, drain_outlet: drain } = scene.byId
  assert.equal(inlet.placement.position[0], 0)
  assert.equal(inlet.placement.position[1] + inlet.spec.size[1] / 2, assembly.cabinet.height / 2)
  assert.equal(drain.placement.position[1], 0)
  for (const utility of [inlet, drain]) {
    const rearClearance = utility.obstacle.worldMin[2] + assembly.cabinet.depth / 2
    assert(rearClearance >= 0 && rearClearance <= 15)
  }
  assert(inlet.ports.out.normal[2] > 0.99)
  assert(drain.ports.in.normal[2] > 0.99)
})

test('cabinet placement uses either free side with room to remove both filter sumps', () => {
  const nodes = ['inlet', 'pp', 'cto', 'drain_outlet'].map((compId, index) => ({
    id: `part-${index}`, data: { compId, compDef: definitions.get(compId), params: {} },
  }))
  const edges = nodes.slice(1).map(({ id: target }, index) => ({
    id: edgeId(nodes[index].id, 'out', target, 'in'), source: nodes[index].id, target,
    sourceHandle: 'out', targetHandle: 'in',
  }))

  for (const [openSide, width] of [[1, 660], [-1, 820]]) {
    const cabinet = { width, height: 565, depth: 475 }
    const obstruction = { id: 'cabinet-insert', name: '固定隔板占位', position: [-openSide * width / 4, 0, 0],
      size: [width / 2 - 22, cabinet.height, cabinet.depth - 18] }
    const assembly = makeAssembly(nodes, false, { cabinet, obstructions: [obstruction],
      placements: Object.fromEntries(nodes.map(node => [node.id, { position: [0, 0, 0] }])) })
    const result = planAutomaticAssembly(nodes, edges, assembly)
    const scene = buildAssembly(nodes, edges, result.assembly)
    assert.equal(result.metrics.validRoutes, edges.length, JSON.stringify(scene.diagnostics))
    assert.deepEqual(scene.diagnostics, [])
    for (const item of scene.items.filter(item => item.type === 'pp' || item.type === 'cto')) {
      assert(openSide * item.placement.position[0] > 45)
      assert(item.placement.position[1] >= 35)
    }
  }
})
