import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Box3, Group, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { buildAssembly, edgeId, makeAssembly } from '../src/assembly.js'
import { createAssemblyViewCamera } from '../src/assemblyCapture.js'
import { clearGroup, populateAssemblyModels, populateAssemblyRoutes } from '../src/assemblyScene.js'
import { assemblyPointerMode, frameBox } from '../src/view3d.js'
import { wireCircuitColors } from '../src/wireCircuitColors.js'
import { routeWirePaths, wireDisplayPaths } from '../src/wirePaths.js'

const presets = [[0.78, 0.55, 1], [0, 1, 0.001], [0, 0, 1], [1, 0, 0]]

const wire = (id, from, to, settings) => ({ edge: { id }, start: { position: from }, end: { position: to }, settings })

test('coincident wire spans take separate visual lanes and keep their terminal coordinates', () => {
  const common = [0, 0, 0]
  const first = [90, 0, 0], second = [75, 0, 0], third = [61, 0, 0]
  const routes = routeWirePaths([wire('first', common, first), wire('second', common, second), wire('third', common, third)])
  assert.deepEqual(routes[0].points, [common, first])
  for (const [route, target] of [[routes[1], second], [routes[2], third]]) {
    assert.deepEqual(route.points.at(0), common)
    assert.deepEqual(route.points.at(-1), target)
    assert.equal(route.waypoints.length, 2)
    assert.notEqual(route.waypoints[0][1], 0)
    assert.equal(route.waypoints[0][1], route.waypoints[1][1])
  }
  assert.notEqual(routes[1].waypoints[0][1], routes[2].waypoints[0][1])
})

test('manual wire points take precedence and visual crossings do not change connections', () => {
  const waypoints = [[40, 0, 0], [80, 0, 0]]
  const automatic = wire('auto', [30, 0, 0], [92, 0, 0])
  const manual = wire('manual', [0, 0, 0], [100, 0, 0], { waypoints })
  const crosses = wire('crossing', [50, -30, 0], [50, 30, 0])
  const [auto, fixed, crossing] = routeWirePaths([automatic, manual, crosses])
  assert.deepEqual(fixed.points, [manual.start.position, ...waypoints, manual.end.position])
  assert.notEqual(auto.waypoints[0][1], 0)
  assert.deepEqual(crossing.points, [crosses.start.position, crosses.end.position])
})

test('saved wire waypoints render as an optional selectable dashed line', () => {
  const nodes = [
    { id: 'supply', data: { compId: 'power' } },
    { id: 'relay', data: { compId: 'relay' } },
  ]
  const edge = { id: edgeId('supply', 'e_plus', 'relay', 'c_plus'), source: 'supply', sourceHandle: 'e_plus',
    target: 'relay', targetHandle: 'c_plus' }
  const waypoints = [[0, 60, -150], [15, 35, -142]]
  const previous = { wires: { [edge.id]: { waypoints } } }
  const assembly = makeAssembly(nodes, false, previous)
  const scene = buildAssembly(nodes, [edge], JSON.parse(JSON.stringify(assembly)))
  const selection = { kind: 'wire', id: edge.id }
  const group = new Group()
  assert.deepEqual(scene.wires[0].waypoints, waypoints)
  populateAssemblyRoutes(group, scene, { showWires: false })
  assert.equal(group.children.length, 0)
  populateAssemblyRoutes(group, scene, { showWires: true, selection })
  assert.equal(group.children.length, 1)
  assert.ok(group.children[0].isLine)
  assert.ok(group.children[0].material.isLineDashedMaterial)
  assert.deepEqual(group.children[0].userData.selection, selection)
  assert.equal(group.children[0].geometry.attributes.position.count, 4)
  clearGroup(group)
})

test('3D wires keep the schematic circuit color and dash rhythm when highlighted', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../backend/data/components.json', import.meta.url), 'utf8'))
  const nodes = [['supply', 'power'], ['relay', 'relay'], ['timer', 'yyc_2s']].map(([id, compId]) => ({
    id, data: { compId, compDef: catalog.components.find(component => component.id === compId) },
  }))
  const edges = [
    ['supply', 'e_plus', 'relay', 'c_plus'], ['supply', 'e_plus', 'timer', 'dc_plus'],
    ['supply', 'e_minus', 'timer', 'dc_minus'],
  ].map(([source, sourceHandle, target, targetHandle]) => ({
    id: edgeId(source, sourceHandle, target, targetHandle), source, sourceHandle, target, targetHandle,
    data: { elec: true },
  }))
  const circuits = wireCircuitColors(nodes, edges)
  const [supply, fanOut, returnWire] = edges.map(edge => circuits.get(edge.id))
  assert.deepEqual(supply, fanOut)
  assert.notEqual(supply.color, returnWire.color)
  assert.notDeepEqual(supply.dash, returnWire.dash)
  const scene = buildAssembly(nodes, edges, makeAssembly(nodes))
  const group = new Group()
  populateAssemblyRoutes(group, scene, { showWires: true, selection: { kind: 'wire', id: edges[0].id } })
  assert.equal(group.children.length, edges.length)
  for (const line of group.children) {
    assert.ok(line.material.isLineDashedMaterial)
    const id = line.userData.selection.id
    const circuit = circuits.get(id)
    assert.equal(line.material.opacity, id === edges[0].id ? 1 : 0.9)
    assert.equal(`#${line.material.color.getHexString()}`, circuit.color.toLowerCase())
    assert.deepEqual([line.material.dashSize, line.material.gapSize], circuit.dash.map(length => length * 1.6))
  }
  clearGroup(group)
})

test('wire display provides separate lanes beside water and neighboring wires', () => {
  const first = wire('first', [0, 0, 0], [100, 0, 0])
  const second = wire('second', [0, 2, 0], [100, 2, 0])
  const routes = routeWirePaths([first, second])
  const pipe = { points: [[-5, 0, 0], [105, 0, 0]], radius: 3.175 }
  const [upper, lower] = wireDisplayPaths(routes, [pipe])

  assert.deepEqual(upper.points, routes[0].points)
  assert.deepEqual(lower.points, routes[1].points)
  const laneCenter = route => {
    const i = route.displayPoints.findIndex(([x]) => x >= 50)
    const first = route.displayPoints[i - 1]
    const second = route.displayPoints[i]
    const t = (50 - first[0]) / (second[0] - first[0])
    return [1, 2].map(axis => first[axis] + t * (second[axis] - first[axis]))
  }
  const [a, b] = [upper, lower].map(laneCenter)
  assert(Math.hypot(...a) >= 9)
  assert(Math.hypot(...b) >= 9)
  assert(Math.hypot(a[0] - b[0], a[1] - b[1]) >= 6)
  for (const route of [upper, lower]) {
    assert.deepEqual(route.displayPoints[0], route.start.position)
    assert.deepEqual(route.displayPoints.at(-1), route.end.position)
  }
})

test('3D crossings rise into dashed bridges without changing wires, waypoints or terminal junctions', () => {
  const across = wire('across', [0, 0, -40], [0, 0, 40], { waypoints: [[0, 0, -20], [0, 0, 0]] })
  const acrossWire = wire('across-wire', [40, 0, -40], [40, 0, 40])
  const horizontal = wire('horizontal', [20, 0, 0], [60, 0, 0])
  const shared = wire('shared', [60, 0, 0], [60, 0, -30])
  const source = routeWirePaths([across, horizontal, acrossWire, shared])
  const pipe = { points: [[-20, 0, 0], [20, 0, 0]], radius: 3.175 }
  const [waterCrossing, , wireCrossing, terminalJunction] = wireDisplayPaths(source, [pipe])

  assert.deepEqual(waterCrossing.points, source[0].points)
  assert.deepEqual(waterCrossing.waypoints, [[0, 0, -20], [0, 0, 0]])
  assert.ok(waterCrossing.displayPoints.some(([x, y, z]) => x === 0 && y > 8 && Math.abs(z) < 1e-9))
  assert.ok(wireCrossing.displayPoints.some(([x, y, z]) => x === 40 && y > 6 && Math.abs(z) < 1e-9))
  assert.deepEqual(terminalJunction.displayPoints, source[3].points)

  const group = new Group()
  const tube = { edge: { id: 'tube' }, points: pipe.points, valid: true, profile: { outerDiameter: 6.35 }, start: { id: 'out' } }
  const scene = { routes: { tube }, wires: source }
  populateAssemblyRoutes(group, scene, { showWires: true, showWater: false })
  assert(group.children.every(child => child.isLine && child.material.isLineDashedMaterial))
  assert.equal(group.children.length, source.length)
  assert.equal(group.children[0].geometry.attributes.position.count, waterCrossing.displayPoints.length)
  clearGroup(group)
  populateAssemblyRoutes(group, scene, { showWires: false, showWater: true })
  assert.equal(group.children.length, 1)
  assert.equal(group.children[0].userData.selection.kind, 'tube')
  clearGroup(group)
})

test('camera drag gestures take priority over component selection and transforms', () => {
  assert.equal(assemblyPointerMode({ button: 0 }), 'primary')
  for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey']) {
    assert.equal(assemblyPointerMode({ button: 0, [modifier]: true }), 'camera')
    assert.equal(assemblyPointerMode({ button: 2, [modifier]: true }), 'ignore')
  }
  assert.equal(assemblyPointerMode({ button: 1 }), 'camera')
  assert.equal(assemblyPointerMode({ button: 2 }), 'ignore')
})

test('a selected RO membrane frames the housing while its removal space remains an optional overlay', () => {
  const node = { id: 'membrane', data: { compId: 'ro_mem', params: { gpd: 600 } } }
  const assembly = makeAssembly([node], false, { placements: { membrane: { position: [0, 30, 0] } } })
  const scene = buildAssembly([node], [], assembly)
  assert.deepEqual(scene.byId.membrane.spec.size, [359, 97, 97])
  assert.ok(scene.diagnostics.some(issue => issue.message.includes('RO 膜抽取空间超出柜内')))

  const selection = { kind: 'component', id: node.id }
  const group = new Group()
  const normal = populateAssemblyModels(group, scene, { selection })
  const outline = normal.groups.get(node.id).children.filter(child => child.isLineSegments)
  assert.equal(outline.length, 1)
  assert.deepEqual(new Box3().setFromObject(outline[0]).getSize(new Vector3()).toArray(), [359, 97, 97])
  assert.deepEqual(normal.bounds.getSize(new Vector3()).toArray(), [371, 97, 97])
  clearGroup(group)

  const open = populateAssemblyModels(group, scene, { selection, showServiceSpace: true })
  const overlays = open.groups.get(node.id).children.filter(child => child.isLineSegments)
  assert.equal(overlays.length, 2)
  const service = overlays.find(child => child.material.isLineDashedMaterial)
  assert.ok(service)
  assert.ok(new Box3().setFromObject(service).min.x < -500)
  const ray = new Raycaster(new Vector3(-520.55, 30, 100), new Vector3(0, 0, -1))
  assert.deepEqual(ray.intersectObject(service), [])
  assert.ok(open.bounds.equals(normal.bounds))
  clearGroup(group)
})

function assertFits(bounds, aspect, direction) {
  const camera = new PerspectiveCamera(39, aspect, 0.6, 100000)
  const { target, position } = frameBox(bounds, camera, new Vector3(...direction), 30)
  camera.position.copy(position)
  camera.lookAt(target)
  assertFramed(bounds, camera)
}

function assertFramed(bounds, camera) {
  camera.updateMatrixWorld()

  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const projected = new Vector3(x, y, z).project(camera)
        assert.ok(Math.abs(projected.x) < 0.9 && Math.abs(projected.y) < 0.9)
        assert.ok(projected.z > -1 && projected.z < 1)
      }
    }
  }
}

test('framing keeps an above-counter faucet visible across narrow and wide views', () => {
  const bounds = new Box3(new Vector3(-380, -2, -260), new Vector3(380, 918, 260))
  for (const aspect of [0.42, 1, 2.7]) {
    for (const direction of presets) assertFits(bounds, aspect, direction)
  }
})

test('framing includes off-center objects after orbiting', () => {
  const bounds = new Box3(new Vector3(-380, -2, -655), new Vector3(1400, 1020, 265))
  assertFits(bounds, 0.65, [-0.35, 0.72, -1])
})

test('printed orthographic views and the current angle frame the complete assembly', () => {
  const bounds = new Box3(new Vector3(-380, -2, -655), new Vector3(1400, 1020, 265))
  const aspect = 1400 / 950
  for (const view of ['iso', 'front', 'top', 'right']) {
    const camera = createAssemblyViewCamera(bounds, view, aspect)
    assert.ok(camera.isOrthographicCamera)
    assertFramed(bounds, camera)
  }
  for (const direction of [[-0.35, 0.72, -1], [1e-7, 1, 0]]) {
    const camera = createAssemblyViewCamera(bounds, 'current', aspect, { direction, fov: 39 })
    assert.ok(camera.isPerspectiveCamera)
    assertFramed(bounds, camera)
  }
  assertFramed(bounds, createAssemblyViewCamera(bounds, 'current', aspect, null))
})

test('orthographic framing fits visible parts rather than an empty box around the assembly', () => {
  const cabinet = new Box3(new Vector3(-380, 0, -260), new Vector3(380, 650, 260))
  const faucet = new Box3(new Vector3(280, 620, 160), new Vector3(350, 920, 215))
  const bounds = cabinet.clone().union(faucet)
  const tight = createAssemblyViewCamera(bounds, 'iso', 1400 / 950, null, [cabinet, faucet])
  const loose = createAssemblyViewCamera(bounds, 'iso', 1400 / 950)
  assert.ok(tight.top < loose.top)
  assertFramed(cabinet, tight)
  assertFramed(faucet, tight)
})
