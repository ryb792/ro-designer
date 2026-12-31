import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultGraph } from '../src/defaultGraph.js'
import { wireCircuitColors } from '../src/wireCircuitColors.js'

const part = (id, compId, params = {}) => ({ id, data: { compId, params }, position: { x: 0, y: 0 } })
const wire = (id, source, sourceHandle, target, targetHandle) => ({
  id, source, sourceHandle, target, targetHandle, data: { elec: true },
})

test('reference diagram assigns common rails and separate pump, inlet and flush colors', () => {
  const { nodes, edges } = defaultGraph()
  const colors = wireCircuitColors(nodes, edges)
  const groups = [...new Map([...colors.values()].map(circuit => [circuit.id, circuit])).values()]
  assert.deepEqual(groups.map(group => group.label), ['公共电源正极', '公共负极回线', '泵控制回路', '进水阀回路', '冲洗阀回路'])
  assert.equal(new Set(groups.map(group => group.color)).size, 5)
  assert.equal(new Set(groups.map(group => group.dash.join(' '))).size, 5)
  for (const { color } of groups) {
    const luminance = hex => {
      const values = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
      const [r, g, b] = values.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    assert((luminance('#f1f6fa') + 0.05) / (luminance(color) + 0.05) >= 4)
  }
  const pump = colors.get('e-n16-o_pump_p-n5-e1')
  assert.deepEqual(colors.get('e-n5-e2-n9-e1'), pump)
  assert.deepEqual(colors.get('e-n9-e2-n6-e_plus'), pump)
  assert.deepEqual(colors.get('e-n6-e_minus-n17-e_minus'), colors.get('e-n21-e_minus-n17-e_minus'))
  assert(!colors.has('e-n1-out-n2-in'))
})

test('circuit identity survives drag, wire direction, redraw order and simulated contacts', () => {
  const { nodes, edges } = defaultGraph()
  const colors = wireCircuitColors(nodes, edges)
  const moved = nodes.slice().reverse().map(node => ({ ...node, position: { x: -node.position.x, y: 100 },
    data: { ...node.data, params: { ...node.data.params, contact_now: 'open', action: 'standby' } } }))
  const reverse = edges.slice().reverse().map(edge => ({ ...edge, source: edge.target, target: edge.source,
    sourceHandle: edge.targetHandle, targetHandle: edge.sourceHandle }))
  assert.deepEqual(wireCircuitColors(moved, reverse), colors)
})

test('isolated terminal strip groups and relay throws do not merge through common supply or return', () => {
  const nodes = [part('power', 'power'), part('block', 'terminal_block'), part('timer', 'yyc_2s'),
    part('trigger', 'low_switch'), part('pump', 'pump'), part('flush', 'flush_valve_2way')]
  const wires = [
    wire('supply', 'power', 'e_plus', 'block', 'a1'),
    wire('return', 'power', 'e_minus', 'block', 'b1'),
    wire('timer dc+', 'block', 'a2', 'timer', 'dc_plus'),
    wire('timer COM', 'timer', 'dc_plus', 'timer', 'com'),
    wire('timer dc-', 'block', 'b2', 'timer', 'dc_minus'),
    wire('pressure feed', 'block', 'a3', 'trigger', 'e1'),
    wire('pressure signal', 'trigger', 'e2', 'timer', 'i_plus'),
    wire('pump NC', 'timer', 'nc', 'pump', 'e_plus'),
    wire('flush NO', 'timer', 'no', 'flush', 'e_plus'),
    wire('pump return', 'pump', 'e_minus', 'block', 'b2'),
    wire('flush return', 'flush', 'e_minus', 'block', 'b3'),
  ]
  const colors = wireCircuitColors(nodes, wires)
  const supply = colors.get('supply'), negative = colors.get('return')
  for (const name of ['timer dc+', 'timer COM', 'pressure feed']) assert.deepEqual(colors.get(name), supply)
  for (const name of ['timer dc-', 'pump return', 'flush return']) assert.deepEqual(colors.get(name), negative)
  assert.equal(colors.get('pressure signal').label, '信号回路')
  assert.equal(colors.get('pump NC').label, '泵控制回路')
  assert.equal(colors.get('flush NO').label, '冲洗阀回路')
  assert.equal(new Set([...colors.values()].map(group => group.color)).size, 5)
})

test('a relay coil circuit stays separate from the switched load, and disconnected generic groups are distinct', () => {
  const nodes = [part('board', 'controller'), part('relay', 'relay'), part('pump', 'pump'),
    part('a', 'generic'), part('b', 'generic'), part('c', 'generic')]
  const wires = [
    wire('coil', 'board', 'o_pump_p', 'relay', 'c_plus'),
    wire('load', 'relay', 'no', 'pump', 'e_plus'),
    wire('feed', 'a', 'port1', 'relay', 'com'),
    wire('first', 'a', 'port2', 'b', 'port1'),
    wire('second', 'b', 'port2', 'c', 'port1'),
  ]
  const colors = wireCircuitColors(nodes, wires)
  assert.deepEqual(colors.get('load'), colors.get('feed'))
  assert.notEqual(colors.get('coil').id, colors.get('load').id)
  assert.notEqual(colors.get('coil').color, colors.get('load').color)
  assert.notEqual(colors.get('first').label, colors.get('second').label)
  assert.notEqual(colors.get('first').color, colors.get('second').color)
})

test('two flush loads on a timer stay grouped while isolated power supplies retain their own colors', () => {
  const nodes = [part('power-a', 'power'), part('power-b', 'power'), part('timer', 'yyc_2s'),
    part('flush-a', 'flush_valve_2way'), part('flush-b', 'flush_kit'), part('board', 'controller')]
  const wires = [
    wire('timer feed', 'power-a', 'e_plus', 'timer', 'com'),
    wire('independent feed', 'power-b', 'e_plus', 'board', 'dc_plus'),
    wire('flush-a', 'timer', 'no', 'flush-a', 'e_plus'),
    wire('flush-b', 'timer', 'nc', 'flush-b', 'e_plus'),
  ]
  const colors = wireCircuitColors(nodes, wires)
  assert.deepEqual(colors.get('flush-a'), colors.get('flush-b'))
  assert.notEqual(colors.get('timer feed').color, colors.get('flush-a').color)
  assert.notEqual(colors.get('timer feed').color, colors.get('independent feed').color)
})

test('expanded palettes remain distinct hexadecimal colors usable by PDF and Three.js', () => {
  const wires = Array.from({ length: 28 }, (_, index) => wire(`wire-${index}`, `a-${index}`, 'p1', `b-${index}`, 'p2'))
  const colors = [...wireCircuitColors([], wires).values()].map(group => group.color)
  assert.equal(new Set(colors).size, wires.length)
  assert(colors.every(color => /^#[a-f0-9]{6}$/.test(color)))
})
