import assert from 'node:assert/strict'
import test from 'node:test'
import { materialCsv, needsViews, parseDesignFile, schematicViewNodes } from '../src/designExport.js'
import { newSimulationRun, restoreSimulationRuns, sameSimulationGraph, simulationFileCount } from '../src/simulationHistory.js'

test('view selection follows the selected files and chapters', () => {
  assert.equal(needsViews(['pdf'], ['overview', 'hydraulic']), false)
  assert.equal(needsViews(['pdf'], ['assembly']), true)
  assert.equal(needsViews(['project', 'views'], []), true)
  assert.equal(needsViews(['project'], ['assembly']), false)
})

test('single-layer sheets retain shared components and omit unrelated cards and hidden nodes', () => {
  const component = (id, ports, hidden = false) => ({ id, hidden, position: { x: 10, y: 30 },
    data: { compDef: { ports } } })
  const water = component('filter', [{}])
  const electric = component('power', [{ elec: true }])
  const shared = component('pump', [{}, { elec: true }])
  const bracket = component('bracket', [])
  const nodes = [water, electric, shared, bracket, component('hidden', [{}], true)]
  assert.deepEqual(schematicViewNodes(nodes, 'combined'), [water, electric, shared, bracket])
  assert.deepEqual(schematicViewNodes(nodes, 'water'), [water, shared])
  assert.deepEqual(schematicViewNodes(nodes, 'electric'), [electric, shared])
  assert.deepEqual(schematicViewNodes([water], 'electric'), [])
})

test('exported project data and older saved projects restore the same design graph', () => {
  const graph = { nodes: [{ id: 'A', component_id: 'pump', params: {} }], edges: [],
    assembly: { tubes: { confirmed: { lock: { cutLength: 250 } } } } }
  const project = parseDesignFile(`\uFEFF${JSON.stringify({ title: ' 厨下方案 ', graph })}`)
  assert.deepEqual(project, { title: '厨下方案', graph })
  assert.deepEqual(parseDesignFile(JSON.stringify(graph)), { title: '', graph })
  assert.throws(() => parseDesignFile('{"graph":{"nodes":[null],"edges":[]}}'), /元件或连线/)
})

test('material CSV uses spreadsheet-safe UTF-8 with full text', () => {
  const csv = materialCsv([{ item: '=RO配件', quantity: 3, unit: '个', price: 10, total: 30, note: '"整盒"' }])
  assert.equal(csv.charCodeAt(0), 0xFEFF)
  assert.match(csv, /"'=RO配件"/)
  assert.match(csv, /"""整盒"""/)
})

test('the design file round-trips distinct renamed runs and their own hydraulic snapshots', () => {
  const graph = { nodes: [{ id: 'n1', component_id: 'pipe', position: { x: 3, y: 4 }, params: { length_m: 1 } }], edges: [] }
  const steady = newSimulationRun({ id: 's1', kind: 'steady', mode: 'assembly', graph, result: { ok: true }, history: [] })
  steady.name = '满桶稳态基准'
  graph.nodes[0].params.length_m = 2
  const dynamic = newSimulationRun({ id: 'd1', kind: 'dynamic', mode: 'assembly', graph,
    result: { ok: true, samples: [{ time_s: 0 }], events: [] }, history: [steady] })
  const imported = parseDesignFile(JSON.stringify({ graph, simulation_runs: [dynamic, steady] }))
  const runs = restoreSimulationRuns(imported)
  assert.deepEqual(runs.map(run => run.name), ['动态 01', '满桶稳态基准'])
  assert.equal(simulationFileCount(runs), 3)
  assert(!sameSimulationGraph(steady.graph, graph))
  graph.nodes[0].position.x = 100
  assert(sameSimulationGraph(dynamic.graph, graph))
  assert.deepEqual(restoreSimulationRuns({ simulation_runs: [...runs, steady, { id: 'bad' }] }), runs)
})

test('older saved steady-state output becomes a selectable run', () => {
  const graph = { nodes: [], edges: [] }
  const result = { ok: true, elements: [{ id: 'route-pipe-10' }] }
  const [run] = restoreSimulationRuns({ result, saved_at: '2026-12-26 10:00' }, { schematic: graph, assembly: graph })
  assert.equal(run.mode, 'assembly')
  assert.equal(run.kind, 'steady')
  assert.equal(run.result, result)
})
