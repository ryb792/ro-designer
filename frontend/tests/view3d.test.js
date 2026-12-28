import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, Group, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { buildAssembly, edgeId, makeAssembly } from '../src/assembly.js'
import { createAssemblyViewCamera } from '../src/assemblyCapture.js'
import { clearGroup, populateAssemblyModels, populateAssemblyRoutes } from '../src/assemblyScene.js'
import { assemblyPointerMode, frameBox } from '../src/view3d.js'
import { routeWirePaths } from '../src/wirePaths.js'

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
