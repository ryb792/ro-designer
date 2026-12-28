import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaultGraph } from '../src/defaultGraph.js'
import { schematicLayout, separateSchematicNodes, suggestSchematicPosition } from '../src/schematicLayout.js'
import { schematicWireLanes, terminalCapacityIssues, terminalUsage } from '../src/electricalConnections.js'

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
