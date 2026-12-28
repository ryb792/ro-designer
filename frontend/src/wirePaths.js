const VISUAL_SPACING = 6
const EPSILON = 1e-6
const AXES = [[0, 1, 0], [1, 0, 0], [0, 0, 1]]

const offset = (point, direction, distance) => point.map((value, index) => value + direction[index] * distance)
const subtract = (a, b) => a.map((value, index) => value - b[index])
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0)
const magnitude = point => Math.hypot(...point)
const unit = (point, size = magnitude(point)) => point.map(value => value / size)
const validPoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)

function segments(points) {
  return points.slice(1).flatMap((to, index) => {
    const from = points[index]
    const vector = subtract(to, from)
    const length = magnitude(vector)
    return length > EPSILON ? [{ from, to, length, direction: unit(vector, length) }] : []
  })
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
  const axis = AXES.reduce((side, next) => Math.abs(dot(next, heading)) < Math.abs(dot(side, heading)) ? next : side)
  const perpendicular = unit(offset(axis, heading, -dot(axis, heading)))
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
