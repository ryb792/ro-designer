import { Box3, Vector3 } from 'three'
import { assemblyItem, assemblyObstructions, buildAssembly, cabinetInterior, itemGeometry, placementFor, tubeProfile,
  utilityConnectionPlacement } from './assembly.js'
import { tubeLockObstacle } from './routing3d.js'

const AXES = ['x', 'y', 'z']
const LOCAL_TRIAL_LIMIT = 38
const TRIAL_LIMIT = 70
const PAD = 7
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const millimeter = value => Math.round(value * 1000) / 1000
const point = values => new Vector3(...values)
const close = (a, b) => Math.abs(a - b) < 0.00001
const dot = (a, b) => a.reduce((total, value, axis) => total + value * b[axis], 0)
const compare = (a, b) => {
  for (let i = 0; i < a.length; i++) if (!close(a[i], b[i])) return a[i] - b[i]
  return 0
}

function geometryContext(assembly, edges, fixedIds) {
  const anchored = new Set(fixedIds)
  const edgeById = new Map(edges.map(edge => [edge.id, edge]))
  const lockPaths = []
  for (const [id, placement] of Object.entries(assembly.placements)) {
    if (placement.pinned === true) anchored.add(id)
  }
  for (const [id, settings] of Object.entries(assembly.tubes)) {
    if (!settings?.lock) continue
    const edge = edgeById.get(id)
    const endpoints = [edge?.source, edge?.target, settings.lock.start?.componentId, settings.lock.end?.componentId]
      .filter(Boolean)
    endpoints.forEach(endpoint => anchored.add(endpoint))
    const tube = tubeLockObstacle(settings.lock, id)
    if (tube) {
      const thickness = tube.radius + tube.sampleError + (settings.lock.profile.clearance ?? 1)
      const positions = tube.points.map(point)
      lockPaths.push({ endpoints, bounds: new Box3().setFromPoints(positions).expandByScalar(thickness),
        spans: positions.slice(1).map((end, index) => new Box3().setFromPoints([positions[index], end]).expandByScalar(thickness)) })
    }
  }
  const blocks = assemblyObstructions(assembly.obstructions).map(({ min, max }) => new Box3(point(min), point(max)))
  return { anchored, lockPaths, blocks, interior: cabinetInterior(assembly.cabinet), cabinet: assembly.cabinet }
}

function checkPlacement(geometry, others, { interior, blocks, lockPaths }, includeLocks = false) {
  const { id, envelope, body, service } = geometry
  let collisions = Number(!interior.containsBox(envelope))
  collisions += blocks.filter(block => body.intersectsBox3(block)).length
  collisions += others.filter(other => envelope.intersectsBox(other.envelope) && body.intersectsOBB(other.body)).length
  const services = service.filter(region => !interior.containsBox(region.bounds)
    || blocks.some(block => region.sweep.intersectsBox3(block))
    || others.some(other => region.bounds.intersectsBox(other.envelope) && region.sweep.intersectsOBB(other.body))).length
  const obstructedOthers = others.reduce((total, other) => total + other.service.filter(region =>
    region.bounds.intersectsBox(envelope) && region.sweep.intersectsOBB(body)).length, 0)
  const locks = includeLocks ? lockPaths.filter(lock => !lock.endpoints.includes(id)
    && envelope.intersectsBox(lock.bounds) && lock.spans.some(span => body.intersectsBox3(span))).length : 0
  return { collisions, services, obstructedOthers, locks }
}

function buildModels(nodes, edges, placements, assembly) {
  const models = new Map(nodes.flatMap(node => {
    const placement = placements[node.id]
    const item = assemblyItem(node, placement, assembly.cabinet)
    return item ? [[node.id, { node, type: item.type, item, placement, links: [], incoming: 0 }]] : []
  }))
  for (const edge of edges) {
    const from = models.get(edge.source)
    const to = models.get(edge.target)
    if (from?.item.ports[edge.sourceHandle]?.medium !== 'water' || to?.item.ports[edge.targetHandle]?.medium !== 'water') continue
    const profile = tubeProfile(assembly.tubes[edge.id], from.item.ports[edge.sourceHandle])
    from.links.push({ neighbor: edge.target, localPort: edge.sourceHandle, neighborPort: edge.targetHandle, profile })
    to.links.push({ neighbor: edge.source, localPort: edge.targetHandle, neighborPort: edge.sourceHandle, profile })
    to.incoming++
  }
  return models
}

function rotatedVariants(model, context) {
  const [pitch, currentYaw, roll] = model.placement.rotation
  return [currentYaw, 0, 180, 90, 270].filter((yaw, i, list) => list.indexOf(yaw) === i
    && (model.type !== 'tank' || i === 0)).map(yaw => {
    const rotation = [pitch, yaw, roll]
    const placement = { ...model.placement, position: [0, 0, 0], rotation }
    const item = assemblyItem(model.node, placement, context.cabinet)
    const geometry = itemGeometry(item, context.cabinet)
    const { interior } = context
    const min = AXES.map(axis => interior.min[axis] - geometry.envelope.min[axis] + PAD)
    const max = AXES.map(axis => interior.max[axis] - geometry.envelope.max[axis] - PAD)
    min[1] = interior.min.y - geometry.envelope.min.y
    if (item.countertop || model.type === 'tank') min[1] = max[1] = 0
    const preferredMinY = item.countertop || model.type === 'tank' ? 0 : Math.max(min[1],
      ...geometry.service.map(region => interior.min.y - region.bounds.min.y))
    return { item, geometry, rotation, min, max, preferredMinY }
  })
}

function translateGeometry(geometry, offset) {
  const delta = point(offset)
  function translated(body) {
    const copy = body.clone()
    copy.center.add(delta)
    return copy
  }
  return { ...geometry, envelope: geometry.envelope.clone().translate(delta), body: translated(geometry.body),
    service: geometry.service.map(region => ({ ...region, bounds: region.bounds.clone().translate(delta), sweep: translated(region.sweep) })) }
}

function bringInside(geometry, placement, context, inset, keepFloor) {
  const room = geometry.service.reduce((combined, region) => combined.union(region.bounds), geometry.envelope.clone())
  if (context.interior.containsBox(room)) return placement
  const offset = AXES.map((axis, i) => {
    const margin = i === 1 && keepFloor ? 0 : inset
    const low = context.interior.min[axis] - room.min[axis] + margin
    const high = context.interior.max[axis] - room.max[axis] - margin
    if (low > high || (i === 1 && keepFloor && (low > 0 || high < 0))) return null
    return i === 1 && keepFloor ? 0 : clamp(0, low, high)
  })
  if (offset.includes(null)) return placement
  return { ...placement, position: placement.position.map((value, axis) => millimeter(value + offset[axis])) }
}

function locationPreference(model, cabinet, variant) {
  const { width, height, depth } = cabinet
  const { type } = model
  const { hand, shelf } = variant
  const utility = utilityConnectionPlacement(type, model.node.data.params, model.placement.dimensions, cabinet)
  if (utility) return utility.position
  if (type === 'tank') return [-hand * width * 0.28, 0, depth * 0.22]
  if (type === 'faucet') return [hand * width * 0.32, height * 0.64, depth * 0.24]
  if (type === 'ro_mem') return [hand * width * 0.22, height * 0.66, depth * 0.16 * shelf]
  if (model.item.spec.serviceVolumes.length) return [-hand * width * 0.22, 36, -depth * 0.27 * shelf]
  if (type === 'pump') return [-hand * width * 0.07, height * 0.48, depth * 0.10 * shelf]
  if (!model.links.length) return [hand * width * 0.28, 0, depth * 0.21]
  return [hand * width * 0.15, height * 0.52, depth * 0.18 * shelf]
}

function placementCandidates(model, basis, relevant, context, variant, refining) {
  const { item, geometry, min, max, preferredMinY } = basis
  const preferred = locationPreference(model, context.cabinet, variant)
  const { width, height, depth } = context.cabinet
  const points = []
  const visited = new Set()
  const option = values => {
    const offset = values.map((value, i) => millimeter(min[i] <= max[i] ? clamp(value, min[i], max[i]) : (min[i] + max[i]) / 2))
    const id = offset.join(',')
    if (!visited.has(id)) { visited.add(id); points.push(offset) }
  }
  for (const { link, port } of relevant) {
    const local = item.ports[link.localPort]
    const bend = link.profile.minBendRadius
    const lead = port.straightLength + local.straightLength
    for (const distance of [lead + 4, lead + bend, lead + bend * 2, lead + bend * 3.5]) {
      option(port.position.map((value, axis) => value + port.normal[axis] * distance - local.position[axis]))
    }
    option(port.position.map((value, axis) => value + port.normal[axis] * (port.straightLength + bend * 1.6)
      - local.normal[axis] * (local.straightLength + bend * 1.6) - local.position[axis]))
  }
  const [x, y, z] = model.placement.position
  option([x, y, z])
  if (refining) {
    for (let axis = 0; axis < 3; axis++) for (const distance of [-60, -28, 28, 60]) {
      option([x, y, z].map((value, i) => i === axis ? value + distance : value))
    }
  }
  const xSlots = [preferred[0], 0, -width * 0.21, width * 0.21, min[0], max[0]]
  const ySlots = [preferred[1], preferredMinY, height * 0.27, height * 0.53, height * 0.76]
  const zSlots = [preferred[2], 0, -depth * 0.27, depth * 0.27, min[2], max[2]]
  for (const x of xSlots) for (const y of ySlots) for (const z of zSlots) option([x, y, z])
  return points.map(offset => ({ offset, geometry: translateGeometry(geometry, offset), preferred }))
}

function portRoom(port, offset, { interior }) {
  return Math.min(...port.normal.flatMap((value, axis) => {
    if (Math.abs(value) < 1e-5) return []
    const face = (value < 0 ? interior.min : interior.max)[AXES[axis]]
    return [(face - port.position[axis] - offset[axis]) / value]
  }))
}

function bendRoom(port, profile) {
  return port.straightLength + profile.minBendRadius + profile.outerDiameter / 2 + (profile.clearance ?? 1)
}

function pathEstimate(item, offset, neighbors, links, context) {
  let cost = 0
  for (const { link, port } of neighbors) {
    const local = item.ports[link.localPort]
    const diff = local.position.map((value, axis) => value + offset[axis] - port.position[axis])
    const length = Math.hypot(...diff)
    const startLead = port.straightLength || 0
    const endLead = local.straightLength || 0
    const bend = link.profile.minBendRadius
    const forward = dot(diff, port.normal)
    const entry = -dot(diff, local.normal)
    const directions = length > 0.01 ? -(forward + entry) / length : 2
    const turning = Math.abs(dot(port.normal, local.normal)) < 0.9
    const shortage = turning ? Math.max(0, startLead + bend - forward) + Math.max(0, endLead + bend - entry)
      : Math.max(0, startLead + endLead - length)
    cost += length + bend * (2 + directions) * 1.7 + shortage * 6
  }
  for (const link of links) {
    const port = item.ports[link.localPort]
    cost += Math.max(0, bendRoom(port, link.profile) - portRoom(port, offset, context)) * 18
  }
  return cost
}

function keepBest(best, candidate, limit) {
  if (best.length >= limit && compare(candidate.score, best.at(-1).score) >= 0) return
  best.push(candidate)
  best.sort((a, b) => compare(a.score, b.score))
  if (best.length > limit) best.pop()
}

function bestPlacements(model, placed, context, variant, limit = 1, refining = false, sampleRegions = false) {
  const neighbors = model.links.flatMap(link => {
    const port = placed.get(link.neighbor)?.item.ports[link.neighborPort]
    return port ? [{ link, port }] : []
  })
  const geometries = [...placed.values()].map(value => value.geometry)
  const best = []
  const regions = new Map()
  for (const basis of rotatedVariants(model, context)) {
    for (const { offset, geometry, preferred } of placementCandidates(model, basis, neighbors, context, variant, refining)) {
      const { locks, collisions, services, obstructedOthers } = checkPlacement(geometry, geometries, context, true)
      const servicePenalty = services + obstructedOthers
      const position = offset.map((value, axis) => basis.item.countertop && axis === 1 ? model.placement.position[1] : value)
      const orientationPenalty = Math.abs(basis.rotation[1] - model.placement.rotation[1]) > 0.1 ? 0.6 : 0
      const distance = Math.hypot(...offset.map((value, axis) => value - preferred[axis]))
      const estimated = pathEstimate(basis.item, offset, neighbors, model.links, context)
      const score = [locks, collisions, servicePenalty, estimated + distance * (neighbors.length ? 0.14 : 0.8) + orientationPenalty]
      const candidate = { placement: { ...model.placement, position, rotation: basis.rotation }, geometry, score }
      keepBest(best, candidate, limit)
      if (sampleRegions && !locks && !collisions && !servicePenalty) {
        const xBand = Math.round(position[0] * 3 / context.cabinet.width)
        const depthBand = Math.sign(position[2])
        const region = xBand + ':' + depthBand
        const prior = regions.get(region)
        if (!prior || compare(score, prior.score) < 0) regions.set(region, candidate)
      }
    }
  }
  return [...new Set([...best, ...[...regions.values()].sort((a, b) => compare(a.score, b.score))])]
}

function placedItem(model, placement, context) {
  const item = assemblyItem(model.node, placement, context.cabinet)
  return { item, geometry: itemGeometry(item, context.cabinet) }
}

function placeUtilityConnections(models, original, context) {
  const placements = { ...original }
  const fixedParts = [...context.anchored].flatMap(id => models.has(id) ? [placedItem(models.get(id), original[id], context).geometry] : [])
  const utilityIds = new Set()
  const { width, height } = context.cabinet
  const lateral = [0, -0.12, 0.12, -0.24, 0.24, -0.36, 0.36]
  for (const [id, model] of models) {
    if (context.anchored.has(id)) continue
    const preferred = utilityConnectionPlacement(model.type, model.node.data.params, model.placement.dimensions, context.cabinet)
    if (!preferred) continue
    const elevations = model.type === 'inlet' ? [0, -0.12, 0.12] : [0]
    const candidates = elevations.flatMap(y => lateral.map(x => ({ ...model.placement, ...preferred,
      position: [width * x, preferred.position[1] + height * y, preferred.position[2]].map(millimeter),
    })))
    for (const placement of candidates) {
      const { geometry } = placedItem(model, placement, context)
      const { collisions, locks, services, obstructedOthers } = checkPlacement(geometry, fixedParts, context, true)
      if (collisions || locks || services || obstructedOthers) continue
      placements[id] = placement
      utilityIds.add(id)
      fixedParts.push(geometry)
      break
    }
  }
  return { placements, utilityIds }
}

function repairTargets(failed, diagnostics, movable) {
  const failures = new Map()
  for (const route of failed) for (const port of [route.start, route.end]) {
    if (!movable.has(port.componentId)) continue
    const list = failures.get(port.componentId) || []
    list.push({ port, profile: route.profile })
    failures.set(port.componentId, list)
  }
  for (const { id, otherId, kind } of diagnostics) {
    if (kind === 'terminal-capacity') continue
    for (const part of [id, otherId]) if (movable.has(part) && !failures.has(part)) failures.set(part, [])
  }
  return [...failures].sort((a, b) => b[1].length - a[1].length)
}

function closeComponents(start, routes, movable) {
  const group = new Set([start])
  for (const id of group) {
    for (const route of routes) {
      if (!route.valid || route.length > route.profile.minBendRadius * 2.5) continue
      const { source, target } = route.edge
      const other = source === id ? target : target === id ? source : null
      if (movable.has(other)) group.add(other)
      if (group.size === 4) return group
    }
  }
  return group
}

function shiftedGroup(group, base, placed, context) {
  if (group.size < 2) return []
  const stationary = [...placed].filter(([id]) => !group.has(id)).map(([, part]) => part.geometry)
  const { width, depth } = context.cabinet
  const moves = [[width * 0.16, 0, 0], [-width * 0.16, 0, 0], [width * 0.30, 0, 0], [-width * 0.30, 0, 0],
    [0, 0, depth * 0.20], [0, 0, -depth * 0.20]]
  return moves.flatMap(offset => {
    const translated = [...group].map(id => translateGeometry(placed.get(id).geometry, offset))
    if (translated.some(geometry => Object.values(checkPlacement(geometry, stationary, context, true)).some(Boolean))) return []
    const next = { ...base }
    for (const id of group) next[id] = { ...base[id], position: base[id].position.map((value, i) => millimeter(value + offset[i])) }
    return [next]
  })
}

function repairPlacements(model, faults, placed, context, sampleRegions = false) {
  const occupied = [...placed.values()].map(item => item.geometry)
  const fits = placement => {
    const { geometry } = placedItem(model, placement, context)
    return !Object.values(checkPlacement(geometry, occupied, context, true)).some(Boolean)
  }
  const relief = portReliefPlacements(model.placement, faults, context).filter(fits)
  const corners = sampleRegions ? wallCornerPlacements(model, faults, context).filter(fits) : []
  const nearby = bestPlacements(model, placed, context, { hand: 1, shelf: 1 }, 4, true, sampleRegions)
  return { relief, corners, nearby: nearby.map(candidate => candidate.placement) }
}

function wallCornerPlacements(model, faults, { interior, cabinet }) {
  const radius = Math.max(0, ...faults.map(({ profile }) => profile?.minBendRadius || 0))
  if (!radius) return []
  const { placement } = model
  const { position } = placement
  return [0, 2].flatMap(axis => {
    const coordinate = AXES[axis]
    const nearMin = position[axis] - interior.min[coordinate] < interior.max[coordinate] - position[axis]
    const wall = nearMin ? interior.min[coordinate] : interior.max[coordinate]
    if (Math.abs(position[axis] - wall) > radius * 3) return []
    const inward = nearMin ? 1 : -1
    const across = axis === 0 ? 2 : 0
    const secondaryAxes = model.item.countertop || model.type === 'tank' ? [across] : [1, across]
    // Free both legs of a turn when an interface is close to a side wall.
    return secondaryAxes.flatMap(secondary => {
      const lower = position[secondary] > (secondary === 1 ? cabinet.height / 2 : 0) ? -1 : 1
      return [lower, -lower].map(direction => ({ ...placement, position: position.map((value, index) => {
        const offset = index === axis ? inward * radius * 2.5 : index === secondary ? direction * radius * 3.2 : 0
        return millimeter(value + offset)
      }) }))
    })
  })
}

function portReliefPlacements(placement, faults, context) {
  return faults.filter(({ port, profile }) => port.normal && Number.isFinite(profile?.minBendRadius)).flatMap(({ port, profile }) => {
    const deficit = Math.max(0, bendRoom(port, profile) - portRoom(port, [0, 0, 0], context))
    return [8, 32, 64].map(extra => ({ ...placement, position: placement.position.map((value, axis) =>
      millimeter(value - port.normal[axis] * (extra + deficit))) }))
  })
}

function greedyPlacement(models, origin, context, variant) {
  const placements = { ...origin }
  const placed = new Map()
  const pending = []
  for (const [id, model] of models) {
    if (context.anchored.has(id)) placed.set(id, placedItem(model, origin[id], context))
    else pending.push(model)
  }
  while (pending.length) {
    function rank(model) {
      const neighbors = model.links.filter(link => placed.has(link.neighbor)).length
      if (model.type === 'tank' || model.item.countertop) return -1000
      if (variant.structureFirst && model.item.spec.serviceVolumes.length) return -600 - neighbors * 10
      if (model.type === 'inlet') return -500
      return (model.links.length ? -10 : 30) - neighbors * 50 + model.incoming * 3
    }
    pending.sort((a, b) => rank(a) - rank(b))
    const model = pending.shift()
    const id = model.node.id
    const [choice] = bestPlacements(model, placed, context, variant)
    placements[id] = choice?.placement || origin[id]
    placed.set(id, placedItem(model, placements[id], context))
  }
  return placements
}

function measure(scene, assembly, baseline, context) {
  const routes = Object.values(scene.routes)
  const locked = routes.filter(route => route.locked)
  const valid = routes.filter(route => route.valid)
  const geometries = scene.items.map(item => itemGeometry(item, context.cabinet))
  let collisionCount = 0
  let clearanceCount = scene.diagnostics.filter(issue => issue.kind === 'service-tube').length
  const footprint = new Box3()
  for (const [index, geometry] of geometries.entries()) {
    const checked = checkPlacement(geometry, geometries.filter((_, other) => index !== other), context)
    collisionCount += checkPlacement(geometry, geometries.slice(0, index), context).collisions
    clearanceCount += checked.services
    footprint.union(geometry.envelope)
  }
  const extent = footprint.getSize(new Vector3())
  const moved = scene.items.filter(({ id }) => {
    const before = baseline.placements[id]
    const after = assembly.placements[id]
    return before.position.some((value, axis) => !close(value, after.position[axis]))
      || before.rotation.some((value, axis) => !close(value, after.rotation[axis])) || before.mount !== after.mount
  }).length
  const diagnosticCount = scene.diagnostics.filter(issue => issue.kind !== 'terminal-capacity').length
  return { moved, fixed: scene.items.filter(item => context.anchored.has(item.id)).length,
    totalRoutes: routes.length, validRoutes: valid.length, invalidRoutes: routes.length - valid.length,
    lockedRoutes: locked.length, invalidLocks: locked.filter(route => !route.valid).length,
    collisionCount, clearanceCount, cutLengthMm: valid.reduce((sum, route) => sum + route.cutLength, 0),
    footprintMm2: extent.x * extent.z, diagnosticCount, feasible: diagnosticCount === 0 }
}

function resultScore(metrics) {
  const { feasible, collisionCount, clearanceCount, invalidRoutes, invalidLocks, diagnosticCount, cutLengthMm, moved } = metrics
  return [invalidLocks, Number(!feasible), collisionCount, clearanceCount, invalidRoutes, diagnosticCount, cutLengthMm, moved]
}

export function planAutomaticAssembly(nodes, edges, assembly, options = {}) {
  const { fixedIds = [], keepManualWaypoints = true, seedPlacements } = options
  const origin = Object.fromEntries(nodes.map((node, index) => [node.id, assembly.placements[node.id] || placementFor(node, index)]))
  const baseline = { ...assembly, placements: { ...assembly.placements, ...origin } }
  const context = geometryContext(baseline, edges, fixedIds)
  const models = buildModels(nodes, edges, origin, baseline)
  const utilities = placeUtilityConnections(models, origin, context)
  const searchContext = { ...context, anchored: new Set([...context.anchored, ...utilities.utilityIds]) }
  const tubes = keepManualWaypoints ? assembly.tubes : Object.fromEntries(Object.entries(assembly.tubes).map(([id, settings]) => {
    if (!settings || settings.lock || !Array.isArray(settings.waypoints)) return [id, settings]
    const { waypoints: removed, ...rest } = settings
    return [id, rest]
  }))
  let attempts = 0
  function evaluate(candidate) {
    const scene = buildAssembly(nodes, edges, candidate)
    const metrics = measure(scene, candidate, baseline, context)
    attempts++
    return { assembly: candidate, metrics, diagnostics: scene.diagnostics, scene }
  }
  const original = evaluate(baseline)
  const protectedLocks = Object.values(original.scene.routes).filter(route => route.locked && route.valid).map(route => route.edge.id)
  const candidateBase = { ...baseline, reserveServiceSpace: true }
  const fitsLocks = candidate => protectedLocks.every(id => candidate.scene.routes[id]?.valid)
  const currentLayout = evaluate({ ...candidateBase, placements: utilities.placements, tubes })
  let best = fitsLocks(currentLayout) ? currentLayout : original
  const seen = new Set()
  const repairBases = [best]
  function consider(placements, routeOrder = candidateBase.routeOrder) {
    if (attempts >= TRIAL_LIMIT) return
    const key = JSON.stringify([Object.values(placements).map(({ position, rotation, mount }) => [position, rotation, mount]), routeOrder])
    if (seen.has(key)) return
    seen.add(key)
    const next = evaluate({ ...candidateBase, placements, tubes, ...(routeOrder ? { routeOrder } : {}) })
    if (!fitsLocks(next)) return
    if (compare(resultScore(next.metrics), resultScore(best.metrics)) < 0) best = next
    return next
  }
  const movable = new Set([...models.keys()].filter(id => !searchContext.anchored.has(id)))
  if (movable.size && (currentLayout.metrics.collisionCount || currentLayout.metrics.clearanceCount)) {
    for (const inset of [3, 1]) {
      const placements = { ...utilities.placements }
      let adjusted = false
      for (const id of movable) {
        const model = models.get(id)
        const { item, geometry } = placedItem(model, placements[id], searchContext)
        const fitted = bringInside(geometry, placements[id], searchContext, inset, item.countertop || model.type === 'tank')
        adjusted ||= fitted !== placements[id]
        placements[id] = fitted
      }
      if (adjusted) repairBases.push(consider(placements))
      if (best.metrics.feasible) break
    }
  }
  if (movable.size && seedPlacements) repairBases.push(consider(Object.fromEntries(Object.entries(utilities.placements).map(([id, placement]) =>
    [id, searchContext.anchored.has(id) ? placement : { ...placement, ...seedPlacements[id] }]))))
  if (movable.size) {
    for (const [hand, shelf, structureFirst] of [[1, 1, true], [1, 1, false], [-1, 1, true], [1, -1, false]]) {
      repairBases.push(consider(greedyPlacement(models, utilities.placements, searchContext, { hand, shelf, structureFirst })))
    }
  }
  const manual = edges.filter(edge => tubes[edge.id]?.waypoints?.length && !tubes[edge.id]?.lock).map(edge => edge.id)
  function prioritizeFailed(placements, failed) {
    const first = failed.map(route => route.edge.id)
    if (!first.length) return
    consider(placements, [...new Set([...manual, ...first])])
    if (first.length > 1) consider(placements, [...new Set([...manual, ...first.toReversed()])])
  }
  for (let pass = 0; pass < 2 && !best.metrics.feasible && attempts < LOCAL_TRIAL_LIMIT; pass++) {
    const previous = best
    const failed = Object.values(best.scene.routes).filter(route => !route.valid && !route.locked)
    prioritizeFailed(best.assembly.placements, failed)
    for (const [id, faults] of repairTargets(failed, best.diagnostics, movable).slice(0, 5)) {
      if (attempts >= LOCAL_TRIAL_LIMIT || best.metrics.feasible) break
      const placements = best.assembly.placements
      const placed = new Map([...models].filter(([other]) => id !== other).map(([other, model]) =>
        [other, placedItem(model, placements[other], searchContext)]))
      const model = { ...models.get(id), placement: placements[id] }
      const { relief, nearby } = repairPlacements(model, faults, placed, searchContext)
      const routeOrder = best.assembly.routeOrder
      for (const placement of [...relief, ...nearby]) {
        consider({ ...placements, [id]: placement }, routeOrder)
        if (attempts >= LOCAL_TRIAL_LIMIT || best.metrics.feasible) break
      }
    }
    if (best === previous) break
    repairBases.push(previous)
  }
  const alternatives = [...new Set([best, ...repairBases.filter(Boolean).sort((a, b) =>
    compare(resultScore(a.metrics), resultScore(b.metrics)))])].slice(0, 3)
  for (const candidate of alternatives) {
    if (best.metrics.feasible || attempts >= TRIAL_LIMIT) break
    const routes = Object.values(candidate.scene.routes)
    const failed = routes.filter(route => !route.valid && !route.locked)
    const placements = candidate.assembly.placements
    const placed = new Map([...models].map(([id, model]) => [id, placedItem(model, placements[id], searchContext)]))
    prioritizeFailed(placements, failed)
    if (best.metrics.feasible) break
    const targets = repairTargets(failed, candidate.diagnostics, movable).slice(0, 5)
    const grouped = new Set()
    const batches = targets.map(([id, faults]) => {
      const otherParts = new Map([...placed].filter(([other]) => id !== other))
      const model = { ...models.get(id), placement: placements[id] }
      const { relief, corners, nearby } = repairPlacements(model, faults, otherParts, searchContext, true)
      const group = closeComponents(id, routes, movable)
      const groupKey = [...group].sort().join(',')
      const together = grouped.has(groupKey) ? [] : shiftedGroup(group, placements, placed, searchContext)
      grouped.add(groupKey)
      return [...corners.map(placement => ({ ...placements, [id]: placement })),
        ...relief.slice(0, 1).map(placement => ({ ...placements, [id]: placement })), ...together,
        ...[...nearby, ...relief.slice(1)].map(placement => ({ ...placements, [id]: placement }))]
    })
    const trialEnd = Math.min(TRIAL_LIMIT, attempts + Math.max(10, Math.floor((TRIAL_LIMIT - attempts) / 2)))
    for (let index = 0; index < Math.max(0, ...batches.map(batch => batch.length)); index++) {
      if (attempts >= trialEnd || best.metrics.feasible) break
      for (const batch of batches) {
        if (batch[index]) consider(batch[index], candidate.assembly.routeOrder)
        if (attempts >= trialEnd || best.metrics.feasible) break
      }
    }
  }
  const { scene: omitted, ...chosen } = best
  return { ...chosen, baselineMetrics: original.metrics, fixedIds: [...models.keys()].filter(id => context.anchored.has(id)), attempts }
}
