const VISUAL_SPACING = 6
const EPSILON = 1e-6
const AXES = [[0, 1, 0], [1, 0, 0], [0, 0, 1]]
const PARALLEL_DOT = 0.985

const offset = (point, direction, distance) => point.map((value, index) => value + direction[index] * distance)
const subtract = (a, b) => a.map((value, index) => value - b[index])
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0)
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u]
const magnitude = point => Math.hypot(...point)
const unit = (point, size = magnitude(point)) => point.map(value => value / size)
const validPoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)

function segment(from, to, radius = 0) {
  const vector = subtract(to, from)
  const length = magnitude(vector)
  return length > EPSILON ? { from, to, length, direction: unit(vector, length), radius } : null
}

function segments(points, radius = 0) {
  return points.slice(1).map((to, index) => segment(points[index], to, radius)).filter(Boolean)
}

function transverse(heading) {
  const axis = AXES.reduce((side, next) => Math.abs(dot(next, heading)) < Math.abs(dot(side, heading)) ? next : side)
  return unit(offset(axis, heading, -dot(axis, heading)))
}

function overlaps(first, second) {
  const from = subtract(second.from, first.from)
  const to = subtract(second.to, first.from)
  const fromAlong = dot(from, first.direction)
  const toAlong = dot(to, first.direction)
  const shared = Math.min(first.length, Math.max(fromAlong, toAlong)) - Math.max(0, Math.min(fromAlong, toAlong))
  if (shared <= EPSILON) return false
  return magnitude(offset(from, first.direction, -fromAlong)) <= EPSILON
    && magnitude(offset(to, first.direction, -toAlong)) <= EPSILON
}

function spacedPath(start, end, occupied) {
  const direct = [start, end]
  const coincides = points => segments(points).some(segment => occupied.some(prior => overlaps(segment, prior)))
  if (!coincides(direct)) return direct

  const vector = subtract(end, start)
  const length = magnitude(vector)
  const heading = unit(vector, length)
  const perpendicular = transverse(heading)
  const lead = Math.min(24, length / 4)
  const entry = offset(start, heading, lead)
  const exit = offset(end, heading, -lead)
  // Each existing segment can coincide with at most one offset per side of the dogleg.
  for (let lane = 1; lane <= occupied.length * 3 + 1; lane++) {
    const shift = Math.ceil(lane / 2) * VISUAL_SPACING * (lane % 2 ? 1 : -1)
    const points = [start, offset(entry, perpendicular, shift), offset(exit, perpendicular, shift), end]
    if (!coincides(points)) return points
  }
  return direct
}

export function routeWirePaths(wires) {
  const occupied = []
  const routes = wires.map(({ settings, ...wire }) => {
    const points = settings?.waypoints
    const manual = Array.isArray(points) && points.length > 0 && points.every(validPoint)
    const route = { ...wire, points: manual ? [wire.start.position, ...points, wire.end.position] : [] }
    if (manual) occupied.push(...segments(route.points))
    return route
  })
  for (const route of routes) {
    if (!route.points.length) {
      route.points = spacedPath(route.start.position, route.end.position, occupied)
      occupied.push(...segments(route.points))
    }
    route.waypoints = route.points.slice(1, -1)
  }
  return routes
}

function nearby(first, second, gap) {
  for (let axis = 0; axis < 3; axis++) {
    const a = Math.min(first.from[axis], first.to[axis])
    const b = Math.max(first.from[axis], first.to[axis])
    if (a > Math.max(second.from[axis], second.to[axis]) + gap ||
        b < Math.min(second.from[axis], second.to[axis]) - gap) return false
  }
  return true
}

function parallelCrowding(first, second) {
  const gap = VISUAL_SPACING + second.radius
  if (!nearby(first, second, gap)) return false
  const alignment = dot(first.direction, second.direction)
  if (Math.abs(alignment) < PARALLEL_DOT) return false
  const from = subtract(second.from, first.from)
  const start = dot(first.direction, from)
  const finish = start + second.length * alignment
  const lo = Math.max(0, Math.min(start, finish))
  const hi = Math.min(first.length, Math.max(start, finish))
  if (hi - lo < VISUAL_SPACING) return false
  const along = (lo + hi) / 2
  const a = offset(first.from, first.direction, along)
  const b = offset(second.from, second.direction, (along - start) / alignment)
  return magnitude(subtract(a, b)) < gap - EPSILON
}

function visualLane(span, occupied) {
  const crowded = candidate => occupied.some(prior => parallelCrowding(candidate, prior))
  if (span.length < 12 || !crowded(span)) return [span.from, span.to]

  const normal = transverse(span.direction)
  const lateral = cross(span.direction, normal)
  const lead = Math.min(18, span.length / 5)
  const entry = offset(span.from, span.direction, lead)
  const exit = offset(span.to, span.direction, -lead)
  for (const spacing of [1, 2, 3, 4, 5, 6]) for (const axis of [normal, lateral]) for (const sign of [1, -1]) {
    const start = offset(entry, axis, sign * spacing * VISUAL_SPACING)
    const end = offset(exit, axis, sign * spacing * VISUAL_SPACING)
    if (!crowded(segment(start, end))) return [span.from, start, end, span.to]
  }
  return [span.from, span.to]
}

function crossingBridge(first, second) {
  const gap = VISUAL_SPACING + second.radius
  if (!nearby(first, second, gap)) return null
  const alignment = dot(first.direction, second.direction)
  if (Math.abs(alignment) >= PARALLEL_DOT) return null
  const separation = subtract(second.from, first.from)
  const alongFirst = dot(separation, first.direction)
  const alongSecond = dot(separation, second.direction)
  const intersection = (alignment * alongFirst - alongSecond) / (1 - alignment * alignment)
  const onSecond = Math.max(0, Math.min(second.length, intersection))
  const along = alongFirst + alignment * onSecond
  const half = Math.min(10 + second.radius, along, first.length - along)
  if (half < 5) return null
  const a = offset(first.from, first.direction, along)
  const b = offset(second.from, second.direction, onSecond)
  const distance = magnitude(subtract(a, b))
  if (distance >= gap) return null
  const normal = unit(cross(first.direction, second.direction))
  const away = dot(subtract(a, b), normal)
  const sign = (Math.abs(away) > EPSILON ? away : dot(normal, [0.31, 1, 0.47])) < 0 ? -1 : 1
  return { start: along - half, end: along + half, lift: gap + 2, normal: normal.map(value => value * sign) }
}

function bridgedSpan(span, occupied) {
  const crossings = occupied.map(prior => crossingBridge(span, prior)).filter(Boolean).sort((a, b) => a.start - b.start)
  const bridges = []
  for (const crossing of crossings) {
    const last = bridges.at(-1)
    if (last && crossing.start <= last.end) {
      last.end = Math.max(last.end, crossing.end)
      last.lift = Math.max(last.lift, crossing.lift)
    } else bridges.push(crossing)
  }
  return [span.from, ...bridges.flatMap(bridge => Array.from({ length: 7 }, (_value, index) => {
    const t = index / 6
    const along = bridge.start + (bridge.end - bridge.start) * t
    return offset(offset(span.from, span.direction, along), bridge.normal, bridge.lift * Math.sin(Math.PI * t))
  })), span.to]
}

function continuousSpans(points) {
  const result = []
  for (const span of segments(points)) {
    const last = result.at(-1)
    // A saved point on a straight run may be exactly at its visible crossing.
    if (last && dot(last.direction, span.direction) > 1 - EPSILON) {
      result[result.length - 1] = segment(last.from, span.to)
    } else result.push(span)
  }
  return result
}

// Presentation-only offsets. Authored waypoints, circuit nets, and pipe geometry stay untouched.
export function wireDisplayPaths(wires, tubes = []) {
  if (!wires.length) return []
  const occupied = tubes.filter(tube => tube.points.every(validPoint)).flatMap(tube => segments(tube.points, tube.radius))
  return wires.map(wire => {
    const displayPoints = [wire.points[0]]
    for (const span of continuousSpans(wire.points)) {
      for (const lane of segments(visualLane(span, occupied))) displayPoints.push(...bridgedSpan(lane, occupied).slice(1))
    }
    occupied.push(...segments(displayPoints))
    return { ...wire, displayPoints: displayPoints.length > 1 ? displayPoints : wire.points }
  })
}
