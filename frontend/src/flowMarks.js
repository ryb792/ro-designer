import { ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three'
import { getComponentFlow } from './componentFlow.js'

const up = new Vector3(0, 1, 0)
const away = new Vector3(0, 0, 1)
const mainColor = 0xb85c12
const portColors = { perm: 0x1460b5, conc: 0x855022 }

function addArrow(group, center, direction, length, color) {
  if (!direction.lengthSq()) return
  direction.normalize()
  const head = length * 0.33
  const shaft = length - head
  const thickness = Math.max(0.8, Math.min(1.5, length * 0.055))
  const orientation = new Quaternion().setFromUnitVectors(up, direction)
  const material = new MeshBasicMaterial({ color })
  const body = new Mesh(new CylinderGeometry(thickness, thickness, shaft, 6), material)
  const tip = new Mesh(new ConeGeometry(thickness * 2.4, head, 8), material)
  body.position.copy(center).addScaledVector(direction, -head / 2)
  tip.position.copy(center).addScaledVector(direction, shaft / 2)
  body.quaternion.copy(orientation)
  tip.quaternion.copy(orientation)
  group.add(body, tip)
}

export function makeFlowMarks(item) {
  const marks = new Group()
  const flows = getComponentFlow(item.node.data.compDef)
  if (flows.length === 0) return marks
  const { ports, size } = item.spec
  const [flow] = flows
  const input = ports[flow.from], output = ports[flow.to]
  if (flows.length === 1 && input && output) {
    const start = new Vector3(...input.position)
    const end = new Vector3(...output.position)
    const direction = end.clone().sub(start)
    const length = Math.max(12, Math.min(45, direction.length() * 0.6))
    const center = start.lerp(end, 0.5)
    center.y = size[1] + 4 + length / 2 * Math.abs(direction.clone().normalize().y)
    addArrow(marks, center, direction, length, mainColor)
  } else {
    const markingPorts = new Map()
    for (const segment of flows) {
      if (ports[segment.from]) markingPorts.set(segment.from, -1)
      if (ports[segment.to]) markingPorts.set(segment.to, 1)
    }
    for (const [id, sign] of markingPorts) {
      const port = ports[id]
      const normal = new Vector3(...port.normal)
      const offset = Math.abs(normal.y) < 0.85 ? up : away
      const center = new Vector3(...port.position).addScaledVector(normal, 7).addScaledVector(offset, 9)
      addArrow(marks, center, normal.multiplyScalar(sign), 17, portColors[id] ?? mainColor)
    }
  }
  return marks
}
