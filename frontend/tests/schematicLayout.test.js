import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaultGraph } from '../src/defaultGraph.js'
import { schematicLayout, separateSchematicNodes, suggestSchematicPosition } from '../src/schematicLayout.js'
import { planSchematicLayout } from '../src/schematicAutoLayout.js'
import { schematicWireLanes, terminalCapacityIssues, terminalUsage } from '../src/electricalConnections.js'
import { schematicWireRoutes } from '../src/schematicWireRoutes.js'

const { components } = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
const definitions = new Map(components.map(definition => [definition.id, definition]))

test('all catalogue ports retain their IDs and sides with individually selectable spacing', () => {
  for (const definition of components) {
    const layout = schematicLayout(definition)
    assert.equal(layout.ports.length, definition.ports.length, definition.id)
    for (const port of definition.ports) {
      assert.equal(layout.ports.find(candidate => candidate.id === port.id)?.side, port.side, `${definition.id}:${port.id}`)
    }
    for (const side of ['left', 'right', 'top', 'bottom']) {
      const anchors = layout.ports.filter(port => port.side === side).map(port => port.anchor)
      assert(anchors.every((anchor, i) => !i || anchor - anchors[i - 1] >= 20), `${definition.id}:${side}`)
    }
  }
})

test('reference scheme and successive palette additions reserve space for cards and handles', () => {
  const sample = defaultGraph().nodes.map(node => ({ ...node,
    data: { ...node.data, compDef: definitions.get(node.data.compId) } }))
  assert.strictEqual(separateSchematicNodes(sample), sample)
  const placed = []
  for (const compDef of components) {
    placed.push({ data: { compDef }, position: suggestSchematicPosition(placed, compDef) })
  }
  assert.strictEqual(separateSchematicNodes(placed), placed)
})

test('organizing overlaps preserves other cards and never changes scheme data', () => {
  const compDef = definitions.get('controller')
  const first = { id: 'first', data: { compDef }, position: { x: 100, y: 100 } }
  const second = { ...first, id: 'second', position: { x: 110, y: 110 } }
  const third = { ...first, id: 'third', position: { x: 300, y: 110 } }
  const arranged = separateSchematicNodes([first, second, third])
  assert.strictEqual(arranged[0], first)
  assert.strictEqual(arranged[2], third)
  assert.notDeepEqual(arranged[1].position, second.position)
  assert.strictEqual(arranged[1].data, second.data)
  assert.strictEqual(separateSchematicNodes(arranged), arranged)
})

function automaticFixture() {
  const graph = defaultGraph()
  return { ...graph, nodes: graph.nodes.map(node => ({ ...node, data: { ...node.data,
    compDef: definitions.get(node.data.compId) } })) }
}

test('automatic layout follows the feed spine and separates pure, tank and waste branches', () => {
  const { nodes, edges } = automaticFixture()
  const before = structuredClone({ nodes, edges })
  const result = planSchematicLayout(nodes, edges)
  const position = Object.fromEntries(result.nodes.map(node => [node.id, node.position]))
  const main = ['n1', 'n2', 'n3', 'n4', 'n5', 'n20', 'n6', 'n7']
  assert(main.every((id, index) => !index || position[main[index - 1]].x < position[id].x))
  assert.equal(position.n1.y, position.n7.y)
  assert.equal(position.n7.y, position.n13.y)
  assert(position.n22.y > position.n7.y)
  assert(position.n12.y > position.n10.y)
  assert.equal(result.metrics.overlaps, 0)
  assert.equal(result.metrics.blocked, 0)
  assert(result.metrics.crossings <= 1)
  assert.deepEqual(result.nodes.map(node => node.id), nodes.map(node => node.id))
  assert(result.nodes.every((node, index) => node.data === nodes[index].data))
  assert.deepEqual({ nodes, edges }, before)
  assert.deepEqual(planSchematicLayout(nodes, edges), result)
})

test('drawing a tee-to-tee pipe from either end keeps the feed path in order', () => {
  const nodes = [['feed', 'inlet'], ['tee-a', 'tee'], ['tee-b', 'tee'], ['ro', 'ro_mem'],
    ['tap', 'faucet'], ['drain', 'drain_outlet']].map(([id, compId]) => ({
    id, position: { x: 0, y: 0 }, data: { compId, compDef: definitions.get(compId) },
  }))
  const edges = [
    { source: 'feed', sourceHandle: 'out', target: 'tee-a', targetHandle: 'p1' },
    { source: 'tee-b', sourceHandle: 'p2', target: 'ro', targetHandle: 'in' },
    { source: 'ro', sourceHandle: 'perm', target: 'tap', targetHandle: 'in' },
    { source: 'ro', sourceHandle: 'conc', target: 'drain', targetHandle: 'in' },
  ]
  const spine = nodes.slice(0, 4)
  for (const [source, sourceHandle, target, targetHandle] of [
    ['tee-a', 'p2', 'tee-b', 'p1'], ['tee-b', 'p1', 'tee-a', 'p2'],
  ]) {
    const result = planSchematicLayout(nodes, [...edges, { source, sourceHandle, target, targetHandle }])
    const positions = new Map(result.nodes.map(node => [node.id, node.position]))
    for (const [index, node] of spine.entries()) {
      assert.equal(positions.get(node.id).y, positions.get('feed').y)
      if (index) assert(positions.get(node.id).x > positions.get(spine[index - 1].id).x)
    }
    assert(positions.get('drain').y > positions.get('ro').y)
  }
})

test('automatic preview keeps pinned coordinates and handles recirculation and electrical islands', () => {
  const { nodes, edges } = automaticFixture()
  const flush = { id: 'pure-flush', position: { x: 0, y: 0 }, data: { compId: 'flush_valve_2way',
    compDef: definitions.get('flush_valve_2way'), params: {} } }
  const splice = { id: 'flush-tee', position: { x: 0, y: 0 }, data: { compId: 'tee',
    compDef: definitions.get('tee'), params: {} } }
  const product = { ...splice, id: 'product-tee' }
  const relay = { id: 'loose-relay', position: { x: 0, y: 0 }, data: { compId: 'relay',
    compDef: definitions.get('relay'), params: {} } }
  nodes.push(flush, splice, product, relay)
  edges.splice(edges.findIndex(edge => edge.source === 'n6' && edge.target === 'n7'), 1)
  edges.splice(edges.findIndex(edge => edge.source === 'n10' && edge.target === 'n11'), 1)
  function water(id, source, sourceHandle, target, targetHandle) {
    return { id, source, sourceHandle, target, targetHandle }
  }
  edges.push(water('pump-feed', 'n6', 'out', splice.id, 'p1'),
    water('flush-back', flush.id, 'out', splice.id, 'p3'),
    water('ro-feed', splice.id, 'p2', 'n7', 'in'),
    water('pure-split', 'n10', 'p2', product.id, 'p1'),
    water('tank-feed', product.id, 'p2', 'n11', 'in'),
    water('pure-feed', product.id, 'p3', flush.id, 'in'))
  const pinned = new Set(['n7', 'n14'])
  const result = planSchematicLayout(nodes, edges, pinned)
  for (const id of pinned) assert.strictEqual(result.nodes.find(node => node.id === id), nodes.find(node => node.id === id))
  assert.equal(result.metrics.overlaps, 0)
  assert(result.nodes.every(({ position }) => Number.isFinite(position.x) && Number.isFinite(position.y)))
  const controls = planSchematicLayout(nodes.filter(node => ['n16', 'n17', relay.id].includes(node.id)), edges)
  assert.equal(controls.metrics.length, 0)
  assert.equal(controls.metrics.overlaps, 0)
})

test('multiple electrical branches fan out and warn only at terminals with a declared limit', () => {
  const node = (id, type, y, params = {}) => ({ id, position: { x: id === 'block' ? 0 : 220, y },
    data: { compDef: definitions.get(type), compId: type, params } })
  const nodes = [node('block', 'terminal_block', 70), node('top', 'power', 0), node('bottom', 'relay', 180)]
  const edges = [
    { id: 'lower', source: 'block', sourceHandle: 'a1', target: 'bottom', targetHandle: 'c_plus', data: { elec: true } },
    { id: 'upper', source: 'top', sourceHandle: 'e_plus', target: 'block', targetHandle: 'a1', data: { elec: true } },
  ]
  assert.equal(terminalUsage(edges).get('block').get('a1'), 2)
  const lanes = schematicWireLanes(nodes, edges)
  assert.equal(lanes.get('lower').source, 0.5)
  assert.equal(lanes.get('upper').target, -0.5)
  const warnings = terminalCapacityIssues(nodes, edges, {})
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].id, 'block')
  assert.match(warnings[0].message, /A1 已接 2 根线，允许 1 根/)
  nodes[0].data.params.terminal_limits = { a1: 2 }
  assert.deepEqual(terminalCapacityIssues(nodes, edges, {}), [])
})

function layoutPart(id, x, y, side) {
  return { id, position: { x, y }, data: { compDef: { ports: [{ id: 'port', side }] } } }
}

function layoutEdge(id, source, target, elec) {
  return { id, source, target, sourceHandle: 'port', targetHandle: 'port', data: { elec } }
}

test('schematic wires take different parallel tracks from water and from each other', () => {
  const nodes = [layoutPart('w1', 0, 120, 'right'), layoutPart('w2', 980, 120, 'left'),
    layoutPart('e1', -190, 120, 'right'), layoutPart('e2', 1170, 120, 'left'),
    layoutPart('e3', -380, 120, 'right'), layoutPart('e4', 1360, 120, 'left')]
  const edges = [layoutEdge('water', 'w1', 'w2', false), layoutEdge('electric1', 'e1', 'e2', true),
    layoutEdge('electric2', 'e3', 'e4', true)]
  const before = structuredClone({ nodes, edges })
  const result = schematicWireRoutes(nodes, edges)
  const railY = 120 + schematicLayout(nodes[0].data.compDef).ports[0].anchor
  const longestHorizontal = ({ points }) => points.slice(1).map((end, index) => [points[index], end])
    .filter(([start, end]) => start[1] === end[1])
    .sort((a, b) => Math.abs(b[0][0] - b[1][0]) - Math.abs(a[0][0] - a[1][0]))[0][0][1]
  const firstY = longestHorizontal(result.get('electric1'))
  const secondY = longestHorizontal(result.get('electric2'))
  assert(Math.abs(firstY - railY) >= 8)
  assert(Math.abs(secondY - railY) >= 8)
  assert(Math.abs(firstY - secondY) >= 8)
  assert.deepEqual({ nodes, edges }, before)
  assert.deepEqual(schematicWireRoutes(nodes, edges), result)
})

test('schematic wires jump at a visible water crossing and keep shared terminal coordinates attached', () => {
  const nodes = [layoutPart('left', -470, 100, 'right'), layoutPart('right', 400, 100, 'left'),
    layoutPart('top', -73, -150, 'bottom'), layoutPart('bottom', -73, 390, 'top'),
    layoutPart('next', 175, 390, 'top')]
  const edges = [layoutEdge('water', 'left', 'right', false), layoutEdge('vertical', 'top', 'bottom', true),
    layoutEdge('branch', 'top', 'next', true)]
  const routes = schematicWireRoutes(nodes, edges)
  assert.deepEqual(routes.get('vertical').points[0], routes.get('branch').points[0])
  assert.notDeepEqual(routes.get('vertical').points[1], routes.get('branch').points[1])
  assert.match(routes.get('vertical').bridgePath, /Q/)
  const noWater = schematicWireRoutes(nodes, edges, false)
  assert.deepEqual(noWater.get('vertical').points, routes.get('vertical').points)
  assert.equal(noWater.get('vertical').bridgePath, '')
})
