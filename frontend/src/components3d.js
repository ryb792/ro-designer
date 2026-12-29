import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { getComponentSpec } from './componentDimensions.js'

export { getComponentSpec } from './componentDimensions.js'

const PALETTE = {
  white: [0xe9eee9, 0.21],
  pale: [0xbbc8c5, 0.24],
  navy: [0x203631, 0.28],
  black: [0x293433, 0.20],
  dark: [0x425451, 0.25],
  steel: [0xa8b8b9, 0.76],
  brass: [0xb58646, 0.72],
  red: [0xc64733, 0.19],
  blue: [0x4e81a8, 0.20],
  teal: [0x3b8d80, 0.22],
  yellow: [0xc9a152, 0.30],
  pcb: [0x32715f, 0.24],
  void: [0x1c2826, 0.08],
}
const VERTICAL = new THREE.Vector3(0, 1, 0)
const DEPTH = new THREE.Vector3(0, 0, 1)
const vec = values => new THREE.Vector3(...values)

function modelBuilder(group, size) {
  const [width, height, depth] = size
  const geometryByMaterial = new Map()

  function add(kind, geometry, position, quaternion) {
    if (quaternion) geometry.applyQuaternion(quaternion)
    geometry.translate(...position)
    if (!geometryByMaterial.has(kind)) geometryByMaterial.set(kind, [])
    geometryByMaterial.get(kind).push(geometry)
  }

  function box(kind, dimensions, position) {
    add(kind, new THREE.BoxGeometry(...dimensions), position)
  }

  function boxFraction(kind, dimensions, position) {
    box(kind, dimensions.map((value, axis) => value * size[axis]), position.map((value, axis) => value * size[axis]))
  }

  function cylinder(kind, radiusTop, radiusBottom, start, end, sides = 16) {
    const direction = vec(end).sub(vec(start))
    const centre = vec(start).addScaledVector(direction, 0.5)
    const quaternion = new THREE.Quaternion().setFromUnitVectors(VERTICAL, direction.clone().normalize())
    add(kind, new THREE.CylinderGeometry(radiusTop, radiusBottom, direction.length(), sides), centre.toArray(), quaternion)
  }

  function round(kind, radius, start, end, sides) {
    cylinder(kind, radius, radius, start, end, sides)
  }

  function lathe(kind, profile, { position = [0, 0, 0], sides = 20, normal = VERTICAL } = {}) {
    const points = profile.map(([radius, axial]) => new THREE.Vector2(radius, axial))
    const quaternion = new THREE.Quaternion().setFromUnitVectors(VERTICAL, normal)
    add(kind, new THREE.LatheGeometry(points, sides), position, quaternion)
  }

  function path(kind, points, radius, segments, curveType = 'centripetal') {
    const curve = new THREE.CatmullRomCurve3(points.map(vec), false, curveType, 0.2)
    add(kind, new THREE.TubeGeometry(curve, segments, radius, 10, false), [0, 0, 0])
  }

  function fillMeshes() {
    for (const [kind, parts] of geometryByMaterial) {
      const [color, metalness] = PALETTE[kind]
      const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts)
      if (parts.length > 1) parts.forEach(part => part.dispose())
      const material = new THREE.MeshStandardMaterial({ color, metalness, roughness: 0.43 })
      group.add(new THREE.Mesh(geometry, material))
    }
  }

  return { width, height, depth, add, boxFraction, cylinder, round, lathe, path, fillMeshes }
}

function filter(model, accent) {
  const { width: w, height: h, depth: d, round, lathe, boxFraction } = model
  const r = Math.min(w, d) / 2
  lathe('white', [[0, 0], [r * 0.70, 0], [r * 0.82, h * 0.012], [r * 0.87, h * 0.041],
    [r * 0.90, h * 0.79], [r * 0.97, h * 0.82], [r * 0.97, h * 0.86], [0, h * 0.86]])
  lathe('navy', [[0, h * 0.83], [r * 0.96, h * 0.83], [r, h * 0.88], [r, h * 0.96],
    [r * 0.93, h], [0, h]])
  round(accent, r * 0.905, [0, 0.65 * h, 0], [0, 0.676 * h, 0], 20)
  round('pale', r * 0.885, [0, 0.088 * h, 0], [0, 0.105 * h, 0], 20)
  round('red', r * 0.11, [r * 0.43, 0.98 * h, 0], [r * 0.43, h, 0], 10)
  boxFraction('navy', [0.92, 0.1, 0.40], [0, 0.925, 0])
}

function inlineHousing(model, membrane = false) {
  const { width: w, height: h, depth: d, round, lathe } = model
  const r = Math.min(h, d) / 2
  lathe('white', [[0, -w / 2], [r * 0.62, -w / 2], [r * 0.86, -w * 0.44], [r * 0.91, -w * 0.34],
    [r * 0.91, w * 0.34], [r * 0.86, w * 0.44], [r * 0.62, w / 2], [0, w / 2]],
    { position: [0, h / 2, 0], normal: vec([1, 0, 0]) })
  const ends = membrane ? 'navy' : 'pale'
  const accent = membrane ? 'teal' : 'yellow'
  for (const sign of [-1, 1]) {
    round(ends, r, [sign * w * 0.386, h / 2, 0], [sign * w * 0.476, h / 2, 0], membrane ? 12 : 16)
    round(accent, r * 0.928, [sign * w * 0.259, h / 2, 0], [sign * w * 0.282, h / 2, 0], 20)
  }
  if (membrane) round('navy', r * 0.30, [w * 0.431, h / 2, d * 0.32], [w / 2, h / 2, d * 0.32], 12)
}

function tank(model) {
  const { width: w, height: h, depth: d, lathe } = model
  const r = Math.min(w, d) / 2
  lathe('white', [[0, h * 0.077], [r * 0.64, h * 0.077], [r * 0.84, h * 0.109], [r * 0.96, h * 0.17],
    [r, h * 0.23], [r, h * 0.76], [r * 0.96, h * 0.83], [r * 0.78, h * 0.892], [r * 0.53, h * 0.927],
    [r * 0.14, h * 0.954], [r * 0.14, h], [0, h]])
  lathe('navy', [[0, 0], [r * 0.81, 0], [r * 0.81, h * 0.112], [r * 0.71, h * 0.125], [0, h * 0.125]])
  lathe('pale', [[r * 0.985, h * 0.505], [r * 1.004, h * 0.505], [r * 1.004, h * 0.520],
    [r * 0.985, h * 0.520]])
}

function pump(model) {
  const { width: w, height: h, depth: d, round, boxFraction, cylinder } = model
  const axisY = h * 0.61
  const motorRadius = Math.min(h * 0.37, d * 0.31)
  boxFraction('steel', [0.94, 0.05, 0.76], [0, 0.03, 0])
  for (const positionX of [-0.35, 0.35]) {
    for (const positionZ of [-0.31, 0.31]) {
      boxFraction('black', [0.16, 0.112, 0.125], [positionX, 0.108, positionZ])
    }
    boxFraction('dark', [0.15, 0.20, 0.72], [positionX, 0.244, 0])
  }
  round('black', motorRadius, [-w * 0.26, axisY, 0], [w * 0.46, axisY, 0], 20)
  round('steel', motorRadius * 1.028, [-w * 0.15, axisY, 0], [-w * 0.205, axisY, 0], 20)
  round('steel', motorRadius * 0.88, [w * 0.45, axisY, 0], [w * 0.5, axisY, 0], 16)
  cylinder('navy', motorRadius * 1.07, motorRadius * 0.83, [-w * 0.50, axisY, 0], [-w * 0.14, axisY, 0], 12)
  round('navy', Math.min(h, d) * 0.153, [-w * 0.36, h * 0.63, -d * 0.5], [-w * 0.36, h * 0.63, d * 0.5])
}

function solenoid(model, caseColor = 'black') {
  const { width: w, height: h, depth: d, round, boxFraction } = model
  const radius = Math.min(d / 4, h * 0.19)
  round('white', radius, [-w / 2, h / 4, 0], [w / 2, h / 4, 0])
  boxFraction('pale', [0.62, 0.30, 0.85], [0, 0.17, 0])
  boxFraction(caseColor, [0.56, 0.62, 0.94], [0, 0.65, 0])
  boxFraction('steel', [0.40, 0.065, 0.73], [0, 0.957, 0])
  boxFraction('navy', [0.80, 0.07, 1], [0, 0.035, 0])
}

function sensor(model, accent) {
  const { width: w, height: h, depth: d, round, boxFraction } = model
  round('white', Math.min(d / 3, h * 0.18), [-w / 2, h * 0.22, 0], [w / 2, h * 0.22, 0])
  boxFraction('black', [0.72, 0.70, 0.94], [0, 0.46, 0])
  boxFraction(accent, [0.72, 0.19, 0.94], [0, 0.84, 0])
  round('steel', Math.min(w, d) * 0.087, [0, h * 0.939, d * 0.29], [0, h, d * 0.29], 10)
}

function faucet(model) {
  const { width: w, height: h, depth: d, path, round } = model
  const back = -0.35 * d
  const r = Math.min(w * 0.145, d * 0.052, h * 0.045)
  round('steel', Math.min(w, d) / 2, [0, 0.113 * h, back], [0, 0.13 * h, back])
  round('steel', w * 0.25, [0, 0.060 * h, back], [0, 0.27 * h, back])
  round('brass', w * 0.16, [0, 0, back], [0, 0.12 * h, back], 10)
  round('steel', w * 0.084, [0, 0.25 * h, back], [w * 0.46, 0.35 * h, back])
  path('steel', [[0, h * 0.24, back], [0, h * 0.58, back], [0, h * 0.81, -0.30 * d],
    [0, h * 0.947, -0.13 * d], [0, h * 0.972, 0.12 * d],
    [0, h * 0.85, 0.34 * d], [0, h * 0.73, 0.43 * d]], r, 30)
  round('dark', r * 1.09, [0, h * 0.716, d * 0.438], [0, h * 0.74, d * 0.422], 12)
}

function plate(model) {
  const { width: w, height: h, depth: d, boxFraction, round } = model
  const thickness = Math.min(h * 0.07, 4)
  boxFraction('steel', [1, 1, thickness / d], [0, 0.5, -0.5 + thickness / d / 2])
  boxFraction('steel', [1, thickness / h, 1], [0, thickness / h / 2, 0])
  for (const x of [-0.36, 0, 0.36]) {
    round('dark', Math.min(w, d) * 0.054, [x * w, thickness, d * 0.23], [x * w, thickness * 1.08, d * 0.23])
    for (const offset of [-0.045, 0.045]) {
      round('dark', Math.min(w, d) * 0.020, [(x + offset) * w, h * 0.65, -d / 2 + thickness],
        [(x + offset) * w, h * 0.65, -d / 2 + thickness + 0.2], 8)
    }
  }
}

function timerRelay(model, spec) {
  const { width: w, height: h, depth: d, boxFraction, round } = model
  boxFraction('pale', [0.91, 0.96, 0.96], [0, 0.48, 0])
  boxFraction('white', [1, 0.20, 1], [0, 0.87, 0])
  boxFraction('white', [0.967, 0.185, 0.969], [0, 0.0925, 0])
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      boxFraction('pale', [0.09, 0.615, 0.092], [side * 0.455, 0.47, end * 0.434])
    }
    boxFraction('dark', [0.025, 0.47, 0.77], [side * 0.454, 0.50, 0])
  }
  for (const port of Object.values(spec.ports)) {
    const [x, y, z] = port.position
    const side = port.normal[0]
    boxFraction('blue', [0.031, 0.28, 0.15], [side * 0.476, y / h, z / d])
    round('brass', Math.min(h * 0.078, d * 0.048), [x - side * w * 0.024, y, z], [x - side * w * 0.007, y, z], 8)
  }

  boxFraction('void', [0.48, 0.023, 0.39], [0, 0.981, -0.23])
  for (const centre of [-0.158, -0.052, 0.054, 0.16]) {
    for (const z of [-0.36, -0.23, -0.10]) {
      boxFraction('steel', [0.06, 0.003, 0.012], [centre, 0.995, z])
    }
    for (const x of [-0.034, 0.034]) for (const z of [-0.295, -0.165]) {
      boxFraction('steel', [0.009, 0.003, 0.097], [centre + x, 0.995, z])
    }
  }
  for (const x of [-0.28, -0.093, 0.093, 0.28]) {
    round('black', d * 0.044, [w * x, h * 0.97, d * 0.26], [w * x, h, d * 0.26], 12)
  }
}

function electrical(model, type) {
  const { width: w, height: h, depth: d, boxFraction, round } = model
  if (type === 'controller') {
    boxFraction('navy', [1, 0.16, 1], [0, 0.08, 0])
    boxFraction('pcb', [0.97, 0.10, 0.96], [0, 0.295, 0])
    boxFraction('black', [0.31, 0.27, 0.34], [-0.09, 0.50, 0.0])
    boxFraction('dark', [0.16, 0.56, 0.30], [0.25, 0.65, -0.18])
    for (const x of [-0.21, 0.0, 0.08]) {
      round('steel', d * 0.048, [w * x, h * 0.39, -0.29 * d], [w * x, h * 0.80, -0.29 * d], 10)
    }
    for (const x of [-0.38, -0.32, -0.26]) {
      round('teal', d * 0.026, [w * x, h * 0.35, 0.10 * d], [w * x, h * 0.60, 0.10 * d], 10)
    }
    return
  }
  if (type === 'power') {
    boxFraction('black', [1, 1, 1], [0, 0.5, 0])
    boxFraction('dark', [0.965, 0.055, 0.96], [0, 0.7, 0])
    boxFraction('pale', [0.46, 0.008, 0.58], [-0.12, 1, 0])
    for (const x of [0.18, 0.24, 0.30, 0.36, 0.42]) {
      boxFraction('dark', [0.025, 0.008, 0.58], [x, 1, 0])
    }
    return
  }
  if (type === 'programmable_relay') {
    boxFraction('black', [1, 0.18, 1], [0, 0.09, 0])
    boxFraction('navy', [0.94, 0.82, 0.92], [0, 0.59, 0])
    boxFraction('dark', [0.61, 0.02, 0.56], [-0.06, 0.992, -0.07])
    boxFraction('teal', [0.40, 0.025, 0.27], [-0.09, 0.997, -0.07])
    for (const x of [-0.20, -0.05, 0.10]) boxFraction('pale', [0.07, 0.03, 0.11], [x, 0.996, 0.29])
    return
  }
  if (type === 'terminal_block') {
    boxFraction('black', [1, 0.18, 1], [0, 0.09, 0])
    for (const x of [-0.26, 0.26]) {
      boxFraction(x < 0 ? 'blue' : 'dark', [0.46, 0.82, 0.98], [x, 0.59, 0])
      for (const z of [-0.3, 0, 0.3]) {
        round('steel', d * 0.061, [w * x, h * 0.95, d * z], [w * x, h, d * z], 10)
      }
    }
    return
  }
  boxFraction('black', [1, 0.22, 1], [0, 0.11, 0])
  boxFraction('blue', [0.88, 0.78, 0.90], [0, 0.61, 0])
  boxFraction('white', [0.62, 0.02, 0.42], [-0.08, 0.995, 0])
}

function portBase(port) {
  return vec(port.position).addScaledVector(vec(port.normal), -port.mouthExtension)
}

function waterFitting(model, port) {
  if (port.fitting === 'tube') return
  const normal = vec(port.normal)
  const base = portBase(port)
  const point = (distance, radius) => [radius, distance]
  if (port.fitting === 'thread') {
    const r = port.nominal.startsWith('1/2') ? 10 : port.nominal.startsWith('3/8') ? 8.15 : 6.6
    const axial = port.mouthExtension
    model.lathe('brass', [
      [r * 0.57, -2], [r, -2], [r, axial * 0.28], [r * 0.89, axial * 0.33], [r, axial * 0.50],
      [r * 0.89, axial * 0.59], [r, axial * 0.73], [r * 0.89, axial * 0.82], [r, axial * 0.93],
      [r * 0.88, axial], [r * 0.57, axial], [r * 0.57, -2],
    ], { position: base.toArray(), sides: 14, normal })
    return
  }
  const bore = port.outerDiameter / 2 + 0.09
  const collar = Math.max(5.15, bore + 2.25)
  const end = port.mouthExtension
  model.lathe('white', [
    point(-4, bore), point(-4, collar + 0.8), point(0.5, collar + 0.8),
    point(1.1, collar), point(end - 1.9, collar), point(end - 1.9, bore), point(-4, bore),
  ], { position: base.toArray(), sides: 14, normal })
  model.lathe('dark', [
    point(end - 1.94, bore), point(end - 1.94, collar), point(end - 0.25, collar),
    point(end, collar - 0.35), point(end, bore), point(end - 1.94, bore),
  ], { position: base.toArray(), sides: 14, normal })
}

function electricTerminal(model, id, port) {
  const base = portBase(port)
  const tip = vec(port.position)
  const normal = vec(port.normal)
  const color = /plus|_p$/.test(id) ? 'red' : /minus|_m$/.test(id) ? 'black' : 'dark'
  model.round(color, 3.0, base.toArray(), tip.clone().addScaledVector(normal, -0.65).toArray(), 8)
  model.round('brass', 1.30, tip.clone().addScaledVector(normal, -0.85).toArray(), tip.toArray(), 8)
}

function fitting(model, spec, type) {
  const { width: w, height: h, depth: d, path, round, cylinder } = model
  const r = Math.min(h, d) * 0.44
  const bodies = Object.values(spec.ports).filter(port => port.medium === 'water').map(port => portBase(port))
  if (type === 'elbow' || (type === 'reducer' && spec.ports.in.normal[2])) {
    const [a, b] = bodies
    path('white', [a.toArray(), [a.x, a.y, d * 0.035], [w * 0.2, b.y, b.z], b.toArray()], r, 12)
    return
  }
  const [a, b, branch] = bodies
  cylinder(type === 'check_valve' ? 'pale' : 'white', r, r, a.toArray(), b.toArray(), 16)
  if (branch) round('white', r * 0.88, [0, h / 2, 0], branch.toArray())
  if (type === 'bulkhead_union') {
    round('steel', Math.min(h, d) * 0.49, [w * 0.02, h / 2, 0], [w * 0.22, h / 2, 0], 6)
    round('dark', r * 1.09, [-w * 0.095, h / 2, 0], [w * 0.02, h / 2, 0], 6)
  }
  if (type === 'reducer' || type === 'check_valve') {
    round(type === 'reducer' ? 'pale' : 'blue', r * 1.12, [-w * 0.19, h / 2, 0], [w * 0.19, h / 2, 0], 8)
  }
  if (type === 'inline_restrictor') {
    round('yellow', r * 1.10, [-w * 0.08, h / 2, 0], [w * 0.08, h / 2, 0], 14)
  }
}

function valve(model, type) {
  const { width: w, height: h, depth: d, round, cylinder, boxFraction } = model
  const r = Math.min(d * 0.39, h * 0.24)
  if (type === 'regulator') {
    round('white', r, [-w / 2, h * 0.33, 0], [w / 2, h * 0.33, 0])
    cylinder('navy', r, r * 1.38, [0, h * 0.12, 0], [0, h * 0.80, 0], 10)
    round('blue', r * 0.82, [0, h * 0.77, 0], [0, h, 0], 10)
    return
  }
  if (type === 'inlet') {
    const x = -w * 0.24
    round('brass', d * 0.31, [x, 0, 0], [x, h * 0.85, 0])
    round('steel', d * 0.46, [x, 0, 0], [x, h * 0.17, 0], 6)
    round('steel', d * 0.43, [x, h * 0.74, 0], [x, h * 0.97, 0], 6)
    round('brass', r, [x, h * 0.47, 0], [w / 2, h * 0.47, 0])
    boxFraction('blue', [0.47, 0.1, 0.29], [0.12, 0.71, 0.25])
    return
  }
  const centreY = type === 'ball_valve' ? h * 0.33 : h / 2
  round('white', r, [-w / 2, centreY, 0], [w / 2, centreY, 0])
  round(type === 'ball_valve' ? 'pale' : 'navy', r * 1.19, [-w * 0.26, centreY, 0], [w * 0.24, centreY, 0], 12)
  if (type === 'ball_valve') {
    round('dark', r * 0.66, [0, centreY, 0], [0, h * 0.80, 0])
    boxFraction('blue', [0.49, 0.21, 0.56], [0.12, 0.895, 0])
  } else {
    round('dark', r * 0.68, [w * 0.42, centreY, 0], [w * 0.5, centreY, 0], 10)
  }
}

function gauge(model, type) {
  const { width: w, height: h, depth: d, round, boxFraction } = model
  const teeY = h * (type === 'gauge' ? 0.14 : 0.22)
  round('white', Math.min(d / 3, teeY * 0.75), [-w / 2, teeY, 0], [w / 2, teeY, 0])
  round('brass', Math.min(w, d) * 0.17, [0, teeY, 0], [0, h * 0.51, 0], 10)
  if (type === 'gauge') {
    const r = Math.min(w * 0.49, h * 0.34)
    round('steel', r, [0, h * 0.65, -d * 0.49], [0, h * 0.65, d * 0.45], 24)
    round('white', r * 0.88, [0, h * 0.65, d * 0.45], [0, h * 0.65, d * 0.5], 24)
    boxFraction('red', [0.032, 0.28, 0.012], [0, 0.735, 0.495])
    round('dark', r * 0.07, [0, h * 0.65, d * 0.45], [0, h * 0.65, d * 0.52], 8)
    return
  }
  round('dark', d * 0.39, [0, h * 0.39, 0], [0, h * 0.76, 0], 12)
  round('teal', d * 0.34, [0, h * 0.76, 0], [0, h * 0.90, 0], 12)
  round('black', d * 0.13, [0, h * 0.90, 0], [0, h, 0], 8)
}

function mountingClip(model) {
  const { width: w, height: h, depth: d, lathe, boxFraction } = model
  const r = Math.min(w / 2, h * 0.51)
  const shape = new THREE.Shape()
  const opening = -Math.PI * 1.2
  const end = Math.PI * 0.20
  const inner = r * 0.82
  shape.absarc(0, 0, r, opening, end, false)
  shape.lineTo(inner * Math.cos(end), inner * Math.sin(end))
  shape.absarc(0, 0, inner, end, opening, true)
  shape.closePath()
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: d * 0.72, bevelEnabled: false, curveSegments: 10 })
  // ExtrudeGeometry is non-indexed. Keep it in its own material slot so that
  // merged default primitives can stay indexed.
  model.add('pale', geometry, [0, h * 0.515, -d * 0.36])
  const base = [0, r * 0.35, 0]
  lathe('white', [[0, -d * 0.30], [r * 0.35, -d * 0.30], [r * 0.35, d * 0.30], [0, d * 0.30]],
    { position: base, sides: 12, normal: DEPTH })
  boxFraction('white', [1, 0.11, 1], [0, 0.055, 0])
}

function drainSaddle(model) {
  const { width: w, height: h, depth: d, round, boxFraction, lathe } = model
  const radius = Math.min(d, h) / 2
  lathe('black', [[radius * 0.77, -w / 2], [radius, -w / 2], [radius, w / 2], [radius * 0.77, w / 2],
    [radius * 0.77, -w / 2]], { position: [0, h * 0.5, 0], normal: vec([1, 0, 0]) })
  boxFraction('dark', [0.46, 0.38, 0.31], [0, 0.5, 0.34])
  for (const z of [-0.42, 0.42]) {
    boxFraction('black', [0.91, 0.20, 0.15], [0, 0.15, z])
    round('steel', Math.min(w, d) * 0.068, [-w * 0.48, h * 0.15, d * z], [w * 0.48, h * 0.15, d * z], 8)
  }
}

function drainOutlet(model) {
  const { width, height, depth, lathe, round } = model
  const radius = Math.min(width, depth) / 2
  const wall = radius * 0.78
  lathe('white', [[wall, 0], [radius * 0.94, 0], [radius * 0.94, height * 0.14],
    [radius * 0.84, height * 0.21], [radius * 0.84, height * 0.68],
    [radius, height * 0.76], [radius, height], [wall, height], [wall, 0]])
  lathe('dark', [[radius * 0.83, height * 0.45], [radius * 0.88, height * 0.45],
    [radius * 0.88, height * 0.65], [radius * 0.83, height * 0.65], [radius * 0.83, height * 0.45]])
  round('pale', radius * 0.24, [0, height * 0.55, radius * 0.75], [0, height * 0.55, depth / 2], 14)
}

function buildBody(type, model, spec) {
  switch (type) {
    case 'pp': return filter(model, 'blue')
    case 'udf': return filter(model, 'teal')
    case 'cto': return filter(model, 'black')
    case 'uf': return filter(model, 'yellow')
    case 't33': return inlineHousing(model)
    case 'ro_mem': return inlineHousing(model, true)
    case 'tank': return tank(model)
    case 'pump': return pump(model)
    case 'flush_kit': return solenoid(model, 'blue')
    case 'solenoid_inlet': return solenoid(model)
    case 'flush_valve_2way': return solenoid(model, 'dark')
    case 'high_switch': return sensor(model, 'red')
    case 'low_switch': return sensor(model, 'blue')
    case 'faucet': return faucet(model)
    case 'gauge':
    case 'tds_probe': return gauge(model, type)
    case 'bracket': return plate(model)
    case 'yyc_2s': return timerRelay(model, spec)
    case 'controller':
    case 'power':
    case 'programmable_relay':
    case 'terminal_block':
    case 'relay': return electrical(model, type)
    case 'elbow':
    case 'tee':
    case 'reducing_tee':
    case 'union':
    case 'bulkhead_union':
    case 'inline_restrictor':
    case 'reducer':
    case 'check_valve': return fitting(model, spec, type)
    case 'inlet':
    case 'regulator':
    case 'ball_valve':
    case 'ratio_valve': return valve(model, type)
    case 'mounting_clip': return mountingClip(model)
    case 'drain_saddle': return drainSaddle(model)
    case 'drain_outlet': return drainOutlet(model)
    case 'pipe': return model.round('pale', Math.min(model.height, model.depth) / 2,
      [-model.width / 2, model.height / 2, 0], [model.width / 2, model.height / 2, 0])
  }
}

export function makeComponentModel(type, spec = getComponentSpec(type)) {
  const group = new THREE.Group()
  group.name = type
  if (!spec) return group
  const model = modelBuilder(group, spec.size)
  buildBody(type, model, spec)
  for (const [id, port] of Object.entries(spec.ports)) {
    if (port.medium === 'water') waterFitting(model, port)
    else if (port.fitting === 'terminal') electricTerminal(model, id, port)
  }
  model.fillMeshes()
  return group
}
