import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, PerspectiveCamera, Vector3 } from 'three'
import { frameBox } from '../src/view3d.js'

const presets = [[0.78, 0.55, 1], [0, 1, 0.001], [0, 0, 1], [1, 0, 0]]

function assertFits(bounds, aspect, direction) {
  const camera = new PerspectiveCamera(39, aspect, 0.6, 100000)
  const { target, position } = frameBox(bounds, camera, new Vector3(...direction), 30)
  camera.position.copy(position)
  camera.lookAt(target)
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
