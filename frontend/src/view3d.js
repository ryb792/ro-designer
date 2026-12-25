import { Vector3 } from 'three'

const VERTICAL = new Vector3(0, 1, 0)
const FRAME_FILL = 0.86

export function frameBox(bounds, camera, direction, minimumDistance) {
  const target = bounds.getCenter(new Vector3())
  const backward = direction.clone().normalize()
  const right = new Vector3().crossVectors(VERTICAL, backward)
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
  else right.normalize()
  const up = new Vector3().crossVectors(backward, right)
  const tanVertical = Math.tan(camera.getEffectiveFOV() * Math.PI / 360) * FRAME_FILL
  const tanHorizontal = tanVertical * camera.aspect
  const corner = new Vector3()
  let distance = minimumDistance

  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).sub(target)
        const depth = corner.dot(backward)
        const side = Math.abs(corner.dot(right)) / tanHorizontal
        const vertical = Math.abs(corner.dot(up)) / tanVertical
        distance = Math.max(distance, depth + Math.max(side, vertical, camera.near * 2))
      }
    }
  }
  return { target, position: backward.multiplyScalar(distance).add(target), distance }
}
