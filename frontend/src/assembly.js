import { Box3, Euler, Matrix4, Quaternion, Vector3 } from 'three'
import { OBB } from 'three/addons/math/OBB.js'
import { getComponentSpec } from './componentDimensions.js'
import { terminalCapacityIssues } from './electricalConnections.js'
import { solveTubeRoute, tubeLockObstacle, tubeOccupiesVolume, TUBE_PROFILES, validateTubeLock } from './routing3d.js'
import { samplePlacements } from './sampleAssembly.js'
import { wireCircuitColors } from './wireCircuitColors.js'
import { routeWirePaths } from './wirePaths.js'

export const DEFAULT_CABINET = { width: 760, height: 650, depth: 520 }
export const DIMENSION_KEYS = ['width', 'height', 'depth']
const radians = Math.PI / 180
const axes = ['X', 'Y', 'Z']
const wallNames = [['柜体左侧壁', '柜体右侧壁'], ['柜底', '柜顶'], ['柜体后壁', '柜体前沿']]
const tubeKey = diameter => diameter === 9.525 ? 'threeEighths' : diameter === 6 ? 'sixMillimeter' : 'quarter'

export const edgeId = (s, sp, t, tp) => JSON.stringify([s, sp, t, tp])

export function lockedAssemblyComponentIds(edges, assembly) {
  return new Set(edges.filter(edge => assembly.tubes?.[edge.id]?.lock).flatMap(edge => [edge.source, edge.target]))
}

const triple = (value, fallback) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
  ? value : fallback

export function placementFor(node, index) {
  return { position: [(index % 4 - 1.5) * 155, 0, Math.floor(index / 4) * 115 - 150],
    rotation: [0, 0, 0], dimensions: {}, name: '' }
}

export function makeAssembly(nodes, templateLayout = false, previous = {}) {
  const savedCabinet = previous?.cabinet || {}
  const cabinet = Object.fromEntries(DIMENSION_KEYS.map(key => [key, positive(savedCabinet[key], DEFAULT_CABINET[key])]))
  return {
    version: 1, cabinet,
    placements: Object.fromEntries(nodes.map((node, index) => {
      const saved = previous?.placements?.[node.id] || {}
      const fallback = placementFor(node, index)
      const sample = templateLayout ? samplePlacements[node.id] : null
      return [node.id, {
        position: triple(saved.position, sample?.position || fallback.position),
        rotation: triple(saved.rotation, sample?.rotation || fallback.rotation),
        dimensions: saved.dimensions && typeof saved.dimensions === 'object' ? saved.dimensions : {},
        name: typeof saved.name === 'string' ? saved.name : '',
        mount: saved.mount === 'countertop' || (!saved.mount && node.data?.compId === 'faucet') ? 'countertop' : 'free',
        ...(saved.pinned === true ? { pinned: true } : {}),
      }]
    })),
    tubes: previous?.tubes && typeof previous.tubes === 'object' ? previous.tubes : {},
    wires: previous?.wires && typeof previous.wires === 'object' && !Array.isArray(previous.wires) ? previous.wires : {},
    ...(Array.isArray(previous?.routeOrder) ? { routeOrder: [...new Set(previous.routeOrder.filter(id => typeof id === 'string'))] } : {}),
    ...(previous?.reserveServiceSpace === true ? { reserveServiceSpace: true } : {}),
    obstructions: (Array.isArray(previous?.obstructions) ? previous.obstructions : [])
      .filter(item => item && typeof item.id === 'string')
      .map(item => ({
        id: item.id, name: typeof item.name === 'string' ? item.name : '柜内障碍物',
        position: triple(item.position, [0, 0, 0]),
        size: triple(item.size, [100, 100, 100]).map(length => positive(length, 100)),
      })),
  }
}

export function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export function utilityConnectionPlacement(type, params, dimensions, cabinet) {
  const inlet = type === 'inlet'
  if (!inlet && type !== 'drain_outlet' && type !== 'drain_saddle') return null
  const { size } = getComponentSpec(type, params, dimensions)
  const rearGap = 8
  const frontToBack = size[inlet ? 0 : 2]
  return {
    position: [0, inlet ? Math.max(0, (cabinet.height - size[1]) / 2) : 0,
      -cabinet.depth / 2 + frontToBack / 2 + rearGap],
    rotation: inlet ? [0, -90, 0] : [0, 0, 0],
  }
}

export function suggestPlacement(type, params, cabinet, items) {
  const spec = getComponentSpec(type, params)
  const front = Math.round(cabinet.depth * 0.25 / 5) * 5
  if (!spec) return [0, 0, front]
  const margin = 8
  const { width, depth } = cabinet
  const limitX = (width - spec.size[0]) / 2 - margin
  const limitZ = (depth - spec.size[2]) / 2 - margin
  const occupied = items.map(item => box({ min: item.obstacle.worldMin, max: item.obstacle.worldMax }))
  for (let z = Math.min(front, Math.max(0, Math.floor(limitZ / 5) * 5)); z >= -limitZ; z -= 35) {
    for (let step = 0; step <= limitX; step += 35) for (const sign of step ? [1, -1] : [1]) {
      const point = new Vector3(step * sign, 0, z)
      const space = box(spec.bounds).translate(point).expandByScalar(margin)
      if (!occupied.some(other => space.intersectsBox(other))) return point.toArray()
    }
  }
  return [0, 0, Math.min(front, Math.max(0, limitZ))]
}

export function assemblyItem(node, placement, cabinet) {
  const spec = getComponentSpec(node.data.compId, node.data.params, placement.dimensions)
  if (!spec) return null
  const countertop = spec.mountingHeight != null && placement.mount === 'countertop'
  if (countertop) placement = { ...placement, position: [placement.position[0], cabinet.height - spec.mountingHeight, placement.position[2]],
    rotation: [0, placement.rotation[1], 0] }
  const rotation = new Euler(...placement.rotation.map(angle => angle * radians), 'XYZ')
  const orientation = new Quaternion().setFromEuler(rotation)
  const transform = new Matrix4().compose(new Vector3(...placement.position), orientation, new Vector3(1, 1, 1))
  const inverse = transform.clone().invert()
  const pos = point => new Vector3(...point).applyMatrix4(transform).toArray()
  const normal = vector => new Vector3(...vector).applyQuaternion(orientation).toArray()
  const toLocal = point => new Vector3(...point).applyMatrix4(inverse).toArray()
  const bounds = spec.bounds || { min: [-spec.size[0] / 2, 0, -spec.size[2] / 2], max: [spec.size[0] / 2, spec.size[1], spec.size[2] / 2] }
  const label = placement.name || node.data.compDef?.name || node.data.compId
  const worldBounds = box(bounds).applyMatrix4(transform)
  return {
    id: node.id, type: node.data.compId, node, placement, spec, rotation, transform, bounds, countertop,
    label,
    obstacle: { id: node.id, name: label, ...bounds, toLocal, worldMin: worldBounds.min.toArray(), worldMax: worldBounds.max.toArray() },
    ports: Object.fromEntries(Object.entries(spec.ports).map(([id, port]) => [id, {
      ...port, id, componentId: node.id, componentLabel: label, position: pos(port.position), normal: normal(port.normal),
      label: node.data.compDef?.ports?.find(definition => definition.id === id)?.label || id,
    }])),
  }
}

function box(bounds) {
  return new Box3(new Vector3(...bounds.min), new Vector3(...bounds.max))
}

const shrink = new Vector3(0.18, 0.18, 0.18)
function orientedBox(bounds, transform, tolerance = shrink) {
  const original = box(bounds)
  const half = original.getSize(new Vector3()).multiplyScalar(0.5).sub(tolerance).max(new Vector3(0.01, 0.01, 0.01))
  const oriented = new OBB(new Vector3(), half).applyMatrix4(transform)
  oriented.center.copy(original.getCenter(new Vector3()).applyMatrix4(transform))
  return oriented
}

export function cabinetInterior({ width, height, depth }) {
  return new Box3(new Vector3(-width / 2 - 0.2, -0.2, -depth / 2 - 0.2),
    new Vector3(width / 2 + 0.2, height + 0.2, depth / 2 + 0.2))
}

export function assemblyObstructions(items = []) {
  return (items || []).map(item => {
    const [x, y, z] = item.position
    const [width, height, depth] = item.size
    const min = [x - width / 2, y, z - depth / 2]
    const max = [x + width / 2, y + height, z + depth / 2]
    return { ...item, min, max }
  })
}

export function itemGeometry(item, cabinet) {
  const envelope = box(item.bounds).applyMatrix4(item.transform)
  for (const port of Object.values(item.ports)) envelope.expandByPoint(new Vector3(...port.position))
  if (item.countertop) envelope.max.y = Math.min(envelope.max.y, cabinet.height)
  return { id: item.id, label: item.label, envelope, body: orientedBox(item.bounds, item.transform),
    service: (item.spec.serviceVolumes || []).map(region => ({
      label: region.label || '拆装净空', bounds: box(region).applyMatrix4(item.transform),
      sweep: orientedBox(region, item.transform),
    })) }
}

function inspectAssembly(items, cabinet, obstructions) {
  const interior = cabinetInterior(cabinet)
  const geometries = items.map(item => itemGeometry(item, cabinet))
  const fixedBoxes = obstructions.map(item => [item, box(item)])
  return geometries.flatMap(({ id, label, envelope, body, service }, index) => {
    const issues = []
    if (!interior.containsBox(envelope)) issues.push({ id, message: `${label} 超出柜内净空` })
    for (const other of geometries.slice(0, index)) {
      if (body.intersectsOBB(other.body)) issues.push({ id, otherId: other.id, message: `${label} 与 ${other.label} 的外形包络相交` })
    }
    for (const [obstruction, boundary] of fixedBoxes) {
      if (body.intersectsBox3(boundary)) issues.push({ id, message: `${label} 与 ${obstruction.name} 相交` })
    }
    for (const region of service) {
      if (!interior.containsBox(region.bounds)) {
        issues.push({ id, message: `${label}的${region.label}超出柜内` })
      } else {
        const blockers = geometries.filter(other => id !== other.id && region.sweep.intersectsOBB(other.body)).map(other => other.label)
        blockers.push(...fixedBoxes.filter(([, boundary]) => region.sweep.intersectsBox3(boundary)).map(([obstruction]) => obstruction.name))
        if (blockers.length) issues.push({ id, message: `${label}的${region.label}被 ${blockers.join('、')} 占用` })
      }
    }
    return issues
  })
}

function serviceObstacles(items) {
  return items.flatMap(item => (item.spec.serviceVolumes || []).map((region, index) => {
    const world = box(region).applyMatrix4(item.transform)
    return { id: `${item.id}:service:${index}`, owner: item.id, name: `${item.label}的${region.label || '拆装净空'}`,
      min: region.min, max: region.max, worldMin: world.min.toArray(), worldMax: world.max.toArray(),
      toLocal: item.obstacle.toLocal }
  }))
}

function walls(cabinet) {
  const min = [-cabinet.width / 2, 0, -cabinet.depth / 2]
  const max = [cabinet.width / 2, cabinet.height, cabinet.depth / 2]
  return axes.flatMap((axis, i) => {
    const lo = [-1000000, -1000000, -1000000]
    const hi = [1000000, 1000000, 1000000]
    const below = [...hi], above = [...lo]
    below[i] = min[i]
    above[i] = max[i]
    const low = { id: `柜体 ${axis}− 边界`, name: wallNames[i][0], min: lo, max: below,
      cabinetBoundary: { axis: i, direction: -1, position: min[i] } }
    const high = { id: `柜体 ${axis}+ 边界`, name: wallNames[i][1], min: above, max: hi,
      cabinetBoundary: { axis: i, direction: 1, position: max[i] } }
    return [low, high]
  })
}

export function tubeProfile(item, start) {
  const standard = TUBE_PROFILES[item?.profile || tubeKey(start?.outerDiameter)] || TUBE_PROFILES.quarter
  const outerDiameter = positive(item?.outerDiameter, standard.outerDiameter)
  const innerDiameter = positive(item?.innerDiameter, standard.innerDiameter)
  const minBendRadius = positive(item?.minBendRadius, standard.minBendRadius)
  const clearance = Number.isFinite(item?.clearance) && item.clearance >= 0 ? item.clearance : standard.clearance ?? 1
  return { ...standard, outerDiameter, innerDiameter, minBendRadius, clearance }
}

export function buildAssembly(nodes, edges, assembly) {
  const items = nodes.map((node, index) => assemblyItem(node, assembly.placements[node.id] || placementFor(node, index), assembly.cabinet)).filter(Boolean)
  const byId = Object.fromEntries(items.map(item => [item.id, item]))
  const obstructions = assemblyObstructions(assembly.obstructions)
  const obstacles = [...items.map(item => item.obstacle), ...walls(assembly.cabinet), ...obstructions]
  const service = serviceObstacles(items)
  const avoidServiceSpace = assembly.reserveServiceSpace === true
  const diagnostics = []
  const routes = {}
  const wires = []
  const water = []
  for (const edge of edges) {
    const start = byId[edge.source]?.ports[edge.sourceHandle]
    const end = byId[edge.target]?.ports[edge.targetHandle]
    const settings = assembly.tubes[edge.id]
    const name = `${byId[edge.source]?.label || edge.source} ${start?.label || edge.sourceHandle} → ${byId[edge.target]?.label || edge.target} ${end?.label || edge.targetHandle}`
    if (!settings?.lock && start?.medium === 'electric' && end?.medium === 'electric') {
      wires.push({ edge, start, end, name, settings: assembly.wires?.[edge.id] })
      continue
    }
    const manual = Array.isArray(settings?.waypoints) && settings.waypoints.length > 0
    water.push({ edge, start, end, name, settings, manual })
  }

  const priority = new Map(assembly.routeOrder?.map((id, index) => [id, index]))
  water.sort((first, second) => Number(second.manual) - Number(first.manual)
    || (priority.get(first.edge.id) ?? priority.size) - (priority.get(second.edge.id) ?? priority.size))
  const reserved = water.map(({ edge, name, settings }) =>
    settings?.lock ? tubeLockObstacle(settings.lock, edge.id, name) : null).filter(Boolean)
  const routed = []
  for (const { edge, start, end, settings, name, manual } of water) {
    const profile = tubeProfile(settings, start)
    const serviceSpaces = service.filter(space => ![edge.source, edge.target].includes(space.owner))
    let route
    if (settings?.lock) {
      route = validateTubeLock({ lock: settings.lock, start, end, profile,
        obstacles: [...obstacles, ...reserved.filter(tube => tube.id !== edge.id)] })
    } else if (!start || !end) {
      route = { valid: false, issues: ['连线引用的元件或端口不存在'], points: [], waypoints: [] }
    } else if (start.medium === 'water' && end.medium === 'water') {
      route = solveTubeRoute({ start, end, profile, waypoints: settings?.waypoints,
        obstacles: [...obstacles, ...reserved, ...routed, ...(!manual && avoidServiceSpace ? serviceSpaces : [])] })
    } else {
      route = { valid: false, issues: ['水路端口与电气端子不能连接'], points: [], waypoints: [] }
    }
    routes[edge.id] = { profile, ...route, edge, name,
      start: start || { componentId: edge.source, id: edge.sourceHandle, label: edge.sourceHandle },
      end: end || { componentId: edge.target, id: edge.targetHandle, label: edge.targetHandle },
    }
    if (route.valid && !route.locked) {
      routed.push({ id: edge.id, name, points: route.points, radius: profile.outerDiameter / 2,
        clearance: profile.clearance, sampleError: route.sampleError })
    }
    if (!route.valid) {
      diagnostics.push({ id: edge.id, message: `${route.locked ? '已锁定管路待复核 · ' : ''}${name}：${route.issues.join('、')}` })
    }
    if (route.locked || (route.valid && (manual || !avoidServiceSpace))) {
      for (const space of serviceSpaces.filter(space => tubeOccupiesVolume(routes[edge.id], space))) {
        diagnostics.push({ id: space.owner, otherId: edge.id, kind: 'service-tube', message: `${space.name}被管路「${name}」占用` })
      }
    }
  }

  diagnostics.push(...inspectAssembly(items, assembly.cabinet, obstructions), ...terminalCapacityIssues(nodes, edges, byId))
  const routesInDiagramOrder = Object.fromEntries(edges.filter(edge => routes[edge.id]).map(edge => [edge.id, routes[edge.id]]))
  return { items, byId, routes: routesInDiagramOrder, wires: routeWirePaths(wires),
    wireColors: wireCircuitColors(nodes, edges), diagnostics, obstructions }
}

export function simulationGraph(graph, routes) {
  const nodes = [...graph.nodes]
  const edges = []
  for (const edge of graph.edges) {
    const id = edgeId(edge.from_node, edge.from_port, edge.to_node, edge.to_port)
    const route = routes[id]
    if (!route?.valid) {
      edges.push(edge)
      continue
    }
    const from = nodes.find(node => node.id === edge.from_node)
    const to = nodes.find(node => node.id === edge.to_node)
    let pipeId = `route-pipe-${nodes.length}`
    while (nodes.some(node => node.id === pipeId)) pipeId += '-'
    nodes.push({
      id: pipeId, component_id: 'pipe',
      params: { size: route.profile.outerDiameter > 8 ? '3分' : '2分', length_m: route.cutLength / 1000,
        inner_diameter_mm: route.profile.innerDiameter,
        elevation_change_mm: route.end.position[1] - route.start.position[1], assembly_route: true },
      position: { x: ((from?.position?.x || 0) + (to?.position?.x || 0)) / 2,
        y: ((from?.position?.y || 0) + (to?.position?.y || 0)) / 2 },
    })
    edges.push({ ...edge, to_node: pipeId, to_port: 'in' }, { ...edge, from_node: pipeId, from_port: 'out' })
  }
  return { nodes, edges }
}
