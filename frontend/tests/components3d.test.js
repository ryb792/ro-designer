import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Box3, Raycaster, Vector3 } from 'three'
import { getComponentSpec, makeComponentModel } from '../src/components3d.js'

const catalogUrl = new URL('../../backend/data/components.json', import.meta.url)
const { components } = JSON.parse(readFileSync(catalogUrl, 'utf8'))

test('every catalogue component has a finite 3D model and corresponding physical terminals', () => {
  for (const component of components) {
    const params = Object.fromEntries(component.params.map(param => [param.key, param.default]))
    const spec = getComponentSpec(component.id, params)
    assert.ok(spec, component.id)
    assert.deepEqual(Object.keys(spec.ports), component.ports.map(port => port.id), component.id)

    const model = makeComponentModel(component.id, spec)
    const envelope = new Box3().setFromObject(model)
    assert.ok(!envelope.isEmpty(), component.id)
    assert.ok([...envelope.min.toArray(), ...envelope.max.toArray()].every(Number.isFinite), component.id)
    assert.ok(model.children.length <= 10, component.id)
    for (const mesh of model.children) {
      const positions = mesh.geometry.getAttribute('position')
      assert.ok(positions.count >= 3 && positions.array.every(Number.isFinite), component.id)
    }
    for (const port of component.ports) {
      const physical = spec.ports[port.id]
      assert.equal(physical.medium, port.elec ? 'electric' : 'water', component.id)
      assert.equal(Math.hypot(...physical.normal), 1, component.id)
      assert.ok(physical.position.every(Number.isFinite), component.id)
    }
  }
})

test('enclosed YYC-2S keeps its published envelope and recessed terminal order', () => {
  const type = 'yyc_2s'
  const spec = getComponentSpec(type)
  const [width, height, depth] = spec.size
  assert.deepEqual(spec.size, [70, 28.6, 45])
  const envelope = new Box3().setFromObject(makeComponentModel(type, spec))
  envelope.getSize(new Vector3()).toArray().forEach((extent, axis) => {
    assert.ok(Math.abs(extent - [width, height, depth][axis]) < 1e-4)
  })
  for (const [side, ports] of [[-1, ['dc_plus', 'dc_minus', 'i_plus', 'i_minus']], [1, ['nc', 'com', 'no']]]) {
    let previousDepth = -Infinity
    for (const id of ports) {
      const port = spec.ports[id]
      assert.equal(port.position[0], side * width / 2)
      assert.deepEqual(port.normal, [side, 0, 0])
      assert.ok(port.position[2] > previousDepth, id)
      previousDepth = port.position[2]
    }
  }
})

function frontSurface(model, x, y, distance) {
  model.updateMatrixWorld(true)
  const ray = new Raycaster(new Vector3(x, y, distance), new Vector3(0, 0, -1))
  return ray.intersectObject(model, true)[0]?.point.z
}

test('the drain outlet has a visible pipe wall and an open bore', () => {
  const spec = getComponentSpec('drain_outlet')
  const [width, height, depth] = spec.size
  const model = makeComponentModel('drain_outlet', spec)
  assert.ok(frontSurface(model, 0, height * 0.85, depth) > width * 0.45)
  const through = new Raycaster(new Vector3(0, height + 10, 0), new Vector3(0, -1, 0))
  assert.deepEqual(through.intersectObject(model, true), [])
})

test('the RO membrane and postfilter include a continuous horizontal shell beneath their rings', () => {
  for (const [type, params] of [['ro_mem', {}], ['ro_mem', { gpd: 400 }], ['t33', {}]]) {
    const spec = getComponentSpec(type, params)
    const [width, height, depth] = spec.size
    const model = makeComponentModel(type, spec)
    for (const x of [-0.2 * width, 0, 0.2 * width]) {
      const surface = frontSurface(model, x, height / 2, depth)
      assert.ok(surface > Math.min(height, depth) * 0.44, type)
    }
  }
})

test('filter and tank trim sits above the main housing without overlapping faces', () => {
  for (const [type, heights] of [['pp', [0.096, 0.661]], ['tank', [0.511]]]) {
    const spec = getComponentSpec(type)
    const [, height, depth] = spec.size
    const model = makeComponentModel(type, spec)
    for (const fraction of heights) {
      const front = frontSurface(model, 0, fraction * height, depth)
      const adjacent = frontSurface(model, 0, (fraction - 0.018) * height, depth)
      assert.ok(front - adjacent > 0.25, type)
    }
  }
})

test('dimensions, inlet port measurements and cleanup clearances are independent', () => {
  const spec = getComponentSpec('pp', {}, {
    width: 108, height: 320, depth: 112,
    ports: { in: { outerDiameter: 6, straightLength: 17, insertionDepth: 16 } },
  })
  assert.deepEqual(spec.size, [108, 320, 112])
  assert.deepEqual(spec.bounds.min, [-54, 0, -56])
  assert.equal(spec.ports.in.position[0], -60)
  assert.equal(spec.ports.in.outerDiameter, 6)
  assert.equal(spec.ports.in.straightLength, 17)
  assert.equal(spec.ports.in.insertionDepth, 16)
  assert.equal(spec.ports.out.outerDiameter, 6.35)
  assert.ok(spec.serviceVolumes[0].min[1] < 0)
})

test('tube, quick sockets and threaded fitting variants keep distinct interface dimensions', () => {
  const pipe = getComponentSpec('pipe', { size: '3分', length_m: 0.6 })
  assert.equal(pipe.size[0], 600)
  assert.equal(pipe.ports.in.outerDiameter, 9.525)
  assert.equal(pipe.ports.in.fitting, 'tube')
  assert.equal(pipe.ports.in.insertionDepth, 0)

  const reducingTee = getComponentSpec('reducing_tee')
  assert.equal(reducingTee.ports.p1.outerDiameter, 9.525)
  assert.equal(reducingTee.ports.p2.outerDiameter, 9.525)
  assert.equal(reducingTee.ports.p3.outerDiameter, 6.35)

  const defaultReducer = getComponentSpec('reducer')
  assert.equal(defaultReducer.ports.in.fitting, 'thread')
  assert.equal(defaultReducer.ports.in.outerDiameter, null)
  assert.equal(defaultReducer.ports.out.outerDiameter, 9.525)
  const tubeReducer = getComponentSpec('reducer', { spec: '3分转2分快接' })
  assert.equal(tubeReducer.ports.in.fitting, 'push-fit')
  assert.equal(tubeReducer.ports.in.outerDiameter, 9.525)
  assert.equal(tubeReducer.ports.out.outerDiameter, 6.35)
})
