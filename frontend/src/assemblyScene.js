import {
  AmbientLight, AxesHelper, Box3, BoxGeometry, BufferGeometry, Color, Curve, DirectionalLight,
  EdgesGeometry, Line, LineBasicMaterial, LineDashedMaterial, LineSegments,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, Path, Scene, Shape, ShapeGeometry,
  TubeGeometry, Vector3,
} from 'three'
import { makeComponentModel } from './components3d.js'
import { makeFlowMarks } from './flowMarks.js'
import { wireDisplayPaths } from './wirePaths.js'

const CAD_COLOR = '#f4f7fa'
export const VIEW_DIRECTIONS = {
  top: [0, 1, 0.001], front: [0, 0, 1], right: [1, 0, 0], iso: [0.78, 0.55, 1],
}

class RoutedCurve extends Curve {
  constructor(points) {
    super()
    this.points = points.map(point => new Vector3(...point))
    this.arcLengthDivisions = this.points.length - 1
  }
  getPoint(t, target = new Vector3()) {
    const fraction = t * (this.points.length - 1)
    const index = Math.min(Math.floor(fraction), this.points.length - 2)
    return target.copy(this.points[index]).lerp(this.points[index + 1], fraction - index)
  }
  getPointAt(t, target) { return this.getPoint(t, target) }
  getTangentAt(t, target) { return this.getTangent(t, target) }
}

function lines(points, options) {
  const geometry = new BufferGeometry().setFromPoints(points.map(point => new Vector3(...point)))
  const line = new Line(geometry, new LineDashedMaterial(options))
  line.computeLineDistances()
  return line
}

export function disposeObject(root) {
  const geometries = new Set(), materials = new Set()
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry)
    for (const material of [object.material].flat().filter(Boolean)) materials.add(material)
  })
  geometries.forEach(geometry => geometry.dispose())
  materials.forEach(material => material.dispose())
}

export function clearGroup(group) {
  disposeObject(group)
  group.clear()
}

function buildCabinet(group, cabinet, faucets) {
  const { width, height, depth } = cabinet
  const frame = new BoxGeometry(width, height, depth)
  const outline = new LineSegments(new EdgesGeometry(frame), new LineBasicMaterial({ color: '#809bb2', transparent: true, opacity: 0.65 }))
  frame.dispose()
  outline.position.y = height / 2
  group.add(outline)
  const floor = new Mesh(new BoxGeometry(width, 1.2, depth),
    new MeshStandardMaterial({ color: '#e0e9f0', roughness: 1 }))
  floor.position.y = -0.62
  group.add(floor)
  const spacing = 50
  const gridPoints = []
  for (let x = Math.ceil(-width / 2 / spacing) * spacing; x <= width / 2; x += spacing) {
    gridPoints.push(new Vector3(x, -0.004, -depth / 2), new Vector3(x, -0.004, depth / 2))
  }
  for (let z = Math.ceil(-depth / 2 / spacing) * spacing; z <= depth / 2; z += spacing) {
    gridPoints.push(new Vector3(-width / 2, -0.004, z), new Vector3(width / 2, -0.004, z))
  }
  group.add(new LineSegments(new BufferGeometry().setFromPoints(gridPoints),
    new LineBasicMaterial({ color: '#a4bacb', transparent: true, opacity: 0.75 })))
  const base = new AxesHelper(Math.min(width, depth) * 0.14)
  base.position.set(-width / 2, 0.5, depth / 2)
  group.add(base)
  if (faucets.length) {
    const countertop = new Shape()
    countertop.moveTo(-width / 2, -depth / 2)
    countertop.lineTo(width / 2, -depth / 2)
    countertop.lineTo(width / 2, depth / 2)
    countertop.lineTo(-width / 2, depth / 2)
    countertop.closePath()
    for (const faucet of faucets) {
      const [x, , z] = faucet.ports.in.position
      const radius = faucet.spec.size[0] * 0.26
      if (Math.abs(x) + radius > width / 2 || Math.abs(z) + radius > depth / 2) continue
      const hole = new Path()
      hole.absarc(x, -z, radius, 0, Math.PI * 2, true)
      countertop.holes.push(hole)
    }
    const top = new Mesh(new ShapeGeometry(countertop, 12),
      new MeshBasicMaterial({ color: '#b4cce0', opacity: 0.13, transparent: true, depthWrite: false }))
    top.rotation.x = -Math.PI / 2
    top.position.y = height
    group.add(top)
  }
}

function highlightBox(min, max, color, dashed = false) {
  const size = new Vector3(...max).sub(new Vector3(...min))
  const geometry = new BoxGeometry(...size.toArray())
  const material = dashed ? new LineDashedMaterial({ color, dashSize: 9, gapSize: 5 }) : new LineBasicMaterial({ color })
  const lines = new LineSegments(new EdgesGeometry(geometry), material)
  if (dashed) lines.computeLineDistances()
  lines.raycast = () => {}
  geometry.dispose()
  lines.position.copy(new Vector3(...min).add(new Vector3(...max)).multiplyScalar(0.5))
  return lines
}

function buildObstructions(group, obstructions) {
  const material = new MeshBasicMaterial({ color: '#b88b55', opacity: 0.16, transparent: true, depthWrite: false })
  for (const item of obstructions) {
    const mesh = new Mesh(new BoxGeometry(...item.size), material)
    mesh.position.set(item.position[0], item.position[1] + item.size[1] / 2, item.position[2])
    group.add(mesh, highlightBox(item.min, item.max, '#aa7d50'))
  }
  if (!obstructions.length) material.dispose()
}

export function createAssemblyWorld(background = CAD_COLOR) {
  const world = new Scene()
  world.background = new Color(background)
  world.add(new AmbientLight('#f7fbff', 1.65))
  const sun = new DirectionalLight('#ffffff', 2.25)
  sun.position.set(-260, 900, 540)
  world.add(sun)
  const rim = new DirectionalLight('#cbdfff', 0.85)
  rim.position.set(540, 500, -450)
  world.add(rim)
  return world
}

export function populateAssemblyFurniture(group, scene, cabinet) {
  buildCabinet(group, cabinet, scene.items.filter(item => item.countertop))
  buildObstructions(group, scene.obstructions)
}

export function populateAssemblyModels(group, scene, { selection, showFlow, showServiceSpace = false, showWarnings = true } = {}) {
  const bounds = new Box3()
  const groups = new Map()
  const warningIds = new Set(showWarnings ? scene.diagnostics.flatMap(issue => [issue.id, issue.otherId]) : [])
  for (const item of scene.items) {
    const model = makeComponentModel(item.type, item.spec)
    model.position.set(...item.placement.position)
    model.rotation.copy(item.rotation)
    model.userData.selection = { kind: 'component', id: item.id }
    bounds.expandByObject(model)
    if (showFlow) model.add(makeFlowMarks(item))
    const active = selection?.kind === 'component' && selection.id === item.id
    if (active) {
      model.add(highlightBox(item.bounds.min, item.bounds.max, '#0d77d2'))
      if (showServiceSpace) for (const volume of item.spec.serviceVolumes || []) {
        model.add(highlightBox(volume.min, volume.max, '#a0751d', true))
      }
    } else if (warningIds.has(item.id)) {
      model.add(highlightBox(item.bounds.min, item.bounds.max, '#d16c2d'))
    }
    group.add(model)
    groups.set(item.id, model)
  }
  return { bounds, groups }
}

function visibleTubePoints(route) {
  if (route.points?.length > 1) return route.points
  return route.locked ? [] : [route.start.position, route.end.position]
}

export function populateAssemblyRoutes(group, scene, { selection, showWater = true, showWires } = {}) {
  const routes = Object.values(scene.routes)
  if (showWater) for (const route of routes) {
    const active = selection?.kind === 'tube' && selection.id === route.edge.id
    const points = visibleTubePoints(route)
    if (points.length < 2 || points.some(point => !point)) continue
    let mesh
    if (route.valid) {
      const path = new RoutedCurve(points)
      const color = active ? '#0073d4' : route.locked ? '#305fa0' : route.start.id === 'conc' ? '#698296' : '#148c9e'
      const radius = route.profile.outerDiameter / 2
      const geometry = new TubeGeometry(path, points.length - 1, radius, 9, false)
      mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.48 }))
    } else {
      mesh = lines(points, { color: active ? '#b74028' : '#d36c42', dashSize: 5, gapSize: 4 })
    }
    mesh.userData.selection = { kind: 'tube', id: route.edge.id }
    group.add(mesh)
  }
  if (showWires) for (const wire of wireDisplayPaths(scene.wires, routes.map(route => ({
    points: visibleTubePoints(route), radius: route.valid ? route.profile.outerDiameter / 2 : 0,
  })))) {
    const active = selection?.kind === 'wire' && selection.id === wire.edge.id
    const circuit = scene.wireColors?.get(wire.edge.id)
    const [dashSize, gapSize] = circuit?.dash?.map(length => length * 1.6) ?? [3, 4]
    const line = lines(wire.displayPoints, {
      color: circuit?.color ?? '#ad7626', dashSize, gapSize, transparent: !active, opacity: active ? 1 : 0.9,
    })
    line.userData.selection = { kind: 'wire', id: wire.edge.id }
    group.add(line)
  }
}
