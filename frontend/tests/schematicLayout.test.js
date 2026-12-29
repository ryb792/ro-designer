import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaultGraph } from '../src/defaultGraph.js'
import { schematicLayout, separateSchematicNodes, suggestSchematicPosition } from '../src/schematicLayout.js'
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
