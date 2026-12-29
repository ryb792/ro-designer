import { getSmoothStepPath } from 'reactflow'
import { schematicWireLanes } from './electricalConnections.js'
import { schematicLayout } from './schematicLayout.js'

const HANDLE_RADIUS = 6.5
const LANE_SPACING = 9
const CROSSING_GAP = 5
const SIDES = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] }
const EPSILON = 0.001

function terminal(node, port) {
  const { position, width, height } = node
  const [dx, dy] = SIDES[port.side]
  const x = dx ? (dx > 0 ? width : 0) + dx * HANDLE_RADIUS : port.anchor
  const y = dy ? (dy > 0 ? height : 0) + dy * HANDLE_RADIUS : port.anchor
  return { point: [position.x + x, position.y + y], side: port.side }
}

function lead({ point, side }, lane) {
  const [dx, dy] = SIDES[side]
  const forward = 14 + Math.abs(lane) * 2
  const lateral = lane * LANE_SPACING
  return [point[0] + dx * forward + Math.abs(dy) * lateral, point[1] + dy * forward + Math.abs(dx) * lateral]
}

function stripDuplicates(points) {
  return points.filter((current, i) => i === 0 || current[0] !== points[i - 1][0] || current[1] !== points[i - 1][1])
}

function segment(from, to) {
  const axis = from[0] === to[0] ? 1 : from[1] === to[1] ? 0 : -1
  if (axis < 0 || from[axis] === to[axis]) return null
  return { axis, line: from[1 - axis], min: Math.min(from[axis], to[axis]), max: Math.max(from[axis], to[axis]) }
}

const span = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c))

function segments(points) {
  return points.slice(1).map((point, i) => segment(points[i], point)).filter(Boolean)
}

function waterSegments({ start, end }) {
  const [path] = getSmoothStepPath({
    sourceX: start.point[0], sourceY: start.point[1], sourcePosition: start.side,
    targetX: end.point[0], targetY: end.point[1], targetPosition: end.side, offset: 16, borderRadius: 0,
  })
  // Zero-radius turns give the same center lines as the rounded water paths.
  const numbers = path.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number)
  return segments(Array.from({ length: numbers.length / 2 }, (_, i) => numbers.slice(i * 2, i * 2 + 2)))
}

function trackOptions(start, end, boxes, occupied, axis) {
  const low = Math.min(start[axis], end[axis])
  const high = Math.max(start[axis], end[axis])
  const middle = (low + high) / 2
  const lines = [...new Set([low, high, middle].flatMap(point => [point - LANE_SPACING, point + LANE_SPACING])
    .concat(boxes.flatMap(box => [box.min[axis] - LANE_SPACING, box.max[axis] + LANE_SPACING]),
      occupied.filter(prior => prior.axis === 1 - axis).flatMap(prior => [prior.line - LANE_SPACING, prior.line + LANE_SPACING])))].sort((a, b) =>
    Math.max(low - a, a - high, 0) - Math.max(low - b, b - high, 0) || Math.abs(a - middle) - Math.abs(b - middle))
  // Include a corridor outside the intervening component bodies when their
  // seams and midpoint are crossed by components or other paths.
  const boxMin = Math.min(low, ...boxes.map(box => box.min[axis]))
  const boxMax = Math.max(high, ...boxes.map(box => box.max[axis]))
  return [...new Set([start[axis], end[axis], middle, ...lines.slice(0, 14),
    boxMin - LANE_SPACING * 2, boxMax + LANE_SPACING * 2])]
}

function crossing(a, b) {
  return a.axis !== b.axis && b.line > a.min + EPSILON && b.line < a.max - EPSILON
    && a.line > b.min + EPSILON && a.line < b.max - EPSILON
}

function score(points, boxes, occupied) {
  let blocked = 0
  let coincident = 0
  let crowding = 0
  let crossings = 0
  let length = 0
  for (const run of segments(points)) {
    const otherAxis = 1 - run.axis
    length += run.max - run.min
    for (const box of boxes) {
      if (run.line > box.min[otherAxis] - 2 && run.line < box.max[otherAxis] + 2) {
        blocked += span(run.min, run.max, box.min[run.axis] - 2, box.max[run.axis] + 2)
      }
    }
    for (const earlier of occupied) {
      if (run.axis !== earlier.axis) {
        if (crossing(run, earlier)) crossings++
        continue
      }
      const separation = Math.abs(run.line - earlier.line)
      if (separation >= LANE_SPACING - EPSILON) continue
      const overlap = span(run.min, run.max, earlier.min, earlier.max)
      if (separation < EPSILON) coincident += overlap
      crowding += overlap * (LANE_SPACING - separation)
    }
  }
  return [blocked, coincident, crowding, length + (points.length - 2) * 5 + crossings * 5]
}

function better(next, previous) {
  const difference = next.findIndex((value, index) => Math.abs(value - previous[index]) > EPSILON)
  return difference >= 0 && next[difference] < previous[difference]
}

function towardBody(lead, next, side) {
  return SIDES[side].some((normal, axis) => (next[axis] - lead[axis]) * normal < -EPSILON)
}

function coincidentRun(run, occupied) {
  return occupied.some(prior => run.axis === prior.axis && Math.abs(run.line - prior.line) < EPSILON
    && span(run.min, run.max, prior.min, prior.max) > EPSILON)
}

function routeBetween(start, end, startSide, endSide, boxes, occupied) {
  const xTracks = trackOptions(start, end, boxes, occupied, 0)
  const yTracks = trackOptions(start, end, boxes, occupied, 1)
  let best = null
  let bestScore = null
  function tryRoute(turns) {
    const points = stripDuplicates([start, ...turns, end])
    const [blocked, coincident, crowding, length] = score(points, boxes, occupied)
    const reversals = points.length > 1 ? Number(towardBody(start, points[1], startSide))
      + Number(towardBody(end, points.at(-2), endSide)) : 0
    const candidate = [blocked, reversals, coincident, crowding, length]
    if (!bestScore || better(candidate, bestScore)) {
      best = points
      bestScore = candidate
    }
  }
  for (const x of xTracks) tryRoute([[x, start[1]], [x, end[1]]])
  for (const y of yTracks) tryRoute([[start[0], y], [end[0], y]])
  if (bestScore.slice(0, 4).some(value => value > EPSILON)) {
    const nearby = (tracks, axis) => [...new Set([...tracks.slice(0, 9), ...best.map(point => point[axis]),
      ...[start, end].flatMap(point => [point[axis] - LANE_SPACING, point[axis] + LANE_SPACING])])]
    const xOptions = nearby(xTracks, 0)
    const yOptions = nearby(yTracks, 1)
    for (const x of xOptions) for (const y of yOptions) {
      tryRoute([[x, start[1]], [x, y], [end[0], y]])
      tryRoute([[start[0], y], [x, y], [x, end[1]]])
    }
  }
  for (let pass = 0; pass < 2 && bestScore[2] > EPSILON; pass++) {
    const initial = best
    for (let index = 0; index < initial.length - 1; index++) {
      const from = initial[index]
      const to = initial[index + 1]
      const run = segment(from, to)
      if (!run || !coincidentRun(run, occupied)) continue
      for (const lane of [1, -1, 2, -2, 3, -3]) {
        const shift = point => point.map((value, axis) => value + (axis === run.axis ? 0 : lane * LANE_SPACING))
        tryRoute([...initial.slice(1, index + 1), shift(from), shift(to), ...initial.slice(index + 1, -1)])
      }
    }
    if (best === initial) break
  }
  return best
}

function drawing(points, occupied) {
  function svgPoint([x, y]) { return `${x} ${y}` }
  let path = `M${svgPoint(points[0])}`
  let bridgePath = ''
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1]
    const to = points[index]
    const run = segment(from, to)
    if (run) {
      const sign = Math.sign(to[run.axis] - from[run.axis])
      const bounds = occupied.filter(prior => crossing(run, prior)).map(prior => sign * prior.line).sort((a, b) => a - b)
      const spans = []
      for (const at of bounds) {
        const first = at - CROSSING_GAP
        const last = at + CROSSING_GAP
        if (first <= sign * from[run.axis] + 2 || last >= sign * to[run.axis] - 2) continue
        const prior = spans.at(-1)
        if (prior && first <= prior[1]) prior[1] = last
        else spans.push([first, last])
      }
      const crossPoint = (coordinate, offset = 0) => svgPoint(run.axis === 0
        ? [sign * coordinate, run.line - offset] : [run.line + offset, sign * coordinate])
      for (const [first, last] of spans) {
        const entry = crossPoint(first)
        const control = crossPoint((first + last) / 2, CROSSING_GAP * 2)
        const curve = `Q${control} ${crossPoint(last)}`
        path += `L${entry}${curve}`
        bridgePath += `M${entry}${curve}`
      }
    }
    path += `L${svgPoint(to)}`
  }
  return { path, bridgePath }
}

export function schematicWireRoutes(nodes, edges, showWater = true) {
  if (!edges.some(edge => edge.data?.elec)) return new Map()
  const layout = new Map(nodes.map(node => [node.id, { ...schematicLayout(node.data.compDef), position: node.position }]))
  const boxes = [...layout.values()].map(({ width, height, position }) => ({
    min: [position.x, position.y], max: [position.x + width, position.y + height],
  }))
  const connections = edges.flatMap(edge => {
    const source = layout.get(edge.source)
    const target = layout.get(edge.target)
    const a = source?.ports.find(port => port.id === edge.sourceHandle)
    const b = target?.ports.find(port => port.id === edge.targetHandle)
    return a && b ? [{ edge, start: terminal(source, a), end: terminal(target, b) }] : []
  })
  const occupied = connections.filter(({ edge }) => !edge.data?.elec).flatMap(waterSegments)
  const visible = showWater ? occupied : []
  const lanes = schematicWireLanes(nodes, edges)
  const result = new Map()
  for (const { edge, start, end } of connections) {
    if (!edge.data?.elec) continue
    const lane = lanes.get(edge.id)
    const travel = routeBetween(lead(start, lane.source), lead(end, lane.target), start.side, end.side, boxes, occupied)
    const points = stripDuplicates([start.point, ...travel, end.point])
    result.set(edge.id, { points, ...drawing(points, visible) })
    const spans = segments(points)
    occupied.push(...spans)
    if (visible !== occupied) visible.push(...spans)
  }
  return result
}
