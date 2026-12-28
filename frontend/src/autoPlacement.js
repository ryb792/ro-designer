import { Box3, Vector3 } from 'three'
import { assemblyItem, assemblyObstructions, buildAssembly, cabinetInterior, itemGeometry, placementFor, tubeProfile,
  utilityConnectionPlacement } from './assembly.js'
import { tubeLockObstacle } from './routing3d.js'

const AXES = ['x', 'y', 'z']
const TRIAL_LIMIT = 38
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

function bestPlacements(model, placed, context, variant, limit = 1, refining = false) {
  const neighbors = model.links.flatMap(link => {
    const port = placed.get(link.neighbor)?.item.ports[link.neighborPort]
    return port ? [{ link, port }] : []
  })
  const geometries = [...placed.values()].map(value => value.geometry)
  const best = []
  for (const basis of rotatedVariants(model, context)) {
    for (const { offset, geometry, preferred } of placementCandidates(model, basis, neighbors, context, variant, refining)) {
      const { locks, collisions, services, obstructedOthers } = checkPlacement(geometry, geometries, context, true)
      const servicePenalty = services + obstructedOthers
      const position = offset.map((value, axis) => basis.item.countertop && axis === 1 ? model.placement.position[1] : value)
      const orientationPenalty = Math.abs(basis.rotation[1] - model.placement.rotation[1]) > 0.1 ? 0.6 : 0
      const distance = Math.hypot(...offset.map((value, axis) => value - preferred[axis]))
      const estimated = pathEstimate(basis.item, offset, neighbors, model.links, context)
      const score = [locks, collisions, servicePenalty, estimated + distance * (neighbors.length ? 0.14 : 0.8) + orientationPenalty]
      if (best.length < limit || compare(score, best.at(-1).score) < 0) {
        best.push({ placement: { ...model.placement, position, rotation: basis.rotation }, geometry, score })
        best.sort((a, b) => compare(a.score, b.score))
        if (best.length > limit) best.pop()
      }
    }
  }
  return best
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

function repairTargets(failed, movable) {
  const failures = new Map()
  for (const route of failed) for (const port of [route.start, route.end]) {
    if (!movable.has(port.componentId)) continue
    const list = failures.get(port.componentId) || []
    list.push({ port, profile: route.profile })
    failures.set(port.componentId, list)
  }
  return [...failures].sort((a, b) => b[1].length - a[1].length)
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
  const { feasible, collisionCount, clearanceCount, invalidRoutes, invalidLocks, diagnosticCount, cutLengthMm, footprintMm2, moved } = metrics
  return [invalidLocks, Number(!feasible), collisionCount, clearanceCount, invalidRoutes, diagnosticCount, cutLengthMm, footprintMm2, moved]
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
  function consider(placements, routeOrder = candidateBase.routeOrder) {
    if (attempts >= TRIAL_LIMIT) return
    const key = JSON.stringify([Object.values(placements).map(({ position, rotation, mount }) => [position, rotation, mount]), routeOrder])
    if (seen.has(key)) return
    seen.add(key)
    const next = evaluate({ ...candidateBase, placements, tubes, ...(routeOrder ? { routeOrder } : {}) })
    if (!fitsLocks(next)) return
    if (compare(resultScore(next.metrics), resultScore(best.metrics)) < 0) best = next
  }
  const movable = new Set([...models.keys()].filter(id => !searchContext.anchored.has(id)))
  if (movable.size && seedPlacements) consider(Object.fromEntries(Object.entries(utilities.placements).map(([id, placement]) =>
    [id, searchContext.anchored.has(id) ? placement : { ...placement, ...seedPlacements[id] }])))
  if (movable.size) {
    for (const [hand, shelf, structureFirst] of [[1, 1, true], [1, 1, false], [-1, 1, true], [1, -1, false]]) {
      consider(greedyPlacement(models, utilities.placements, searchContext, { hand, shelf, structureFirst }))
    }
  }
  for (let pass = 0; pass < 2 && !best.metrics.feasible && attempts < TRIAL_LIMIT; pass++) {
    const previous = best
    const failed = Object.values(best.scene.routes).filter(route => !route.valid && !route.locked)
    const first = failed.map(route => route.edge.id)
    if (first.length) {
      const manual = edges.filter(edge => tubes[edge.id]?.waypoints?.length && !tubes[edge.id]?.lock).map(edge => edge.id)
      consider(best.assembly.placements, [...new Set([...manual, ...first])])
      if (first.length > 1) consider(best.assembly.placements, [...new Set([...manual, ...first.toReversed()])])
    }
    for (const [id, faults] of repairTargets(failed, movable).slice(0, 5)) {
      if (attempts >= TRIAL_LIMIT || best.metrics.feasible) break
      const placements = best.assembly.placements
      const placed = new Map([...models].filter(([other]) => id !== other).map(([other, model]) =>
        [other, placedItem(model, placements[other], searchContext)]))
      const model = { ...models.get(id), placement: placements[id] }
      const occupied = [...placed.values()].map(item => item.geometry)
      const relief = portReliefPlacements(model.placement, faults, searchContext).filter(placement => {
        const geometry = placedItem(model, placement, searchContext).geometry
        const checked = checkPlacement(geometry, occupied, searchContext, true)
        return !checked.collisions && !checked.locks && !checked.services && !checked.obstructedOthers
      })
      const refined = bestPlacements(model, placed, searchContext, { hand: 1, shelf: 1 }, 4, true).map(option => option.placement)
      const order = best.assembly.routeOrder
      for (const placement of [...relief, ...refined]) {
        consider({ ...placements, [id]: placement }, order)
        if (best.metrics.feasible) break
      }
    }
    if (best === previous) break
  }
  const { scene: omitted, ...chosen } = best
  return { ...chosen, baselineMetrics: original.metrics, fixedIds: [...models.keys()].filter(id => context.anchored.has(id)), attempts }
}
