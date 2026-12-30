const SPEC_SOURCE = 'https://www.johnguest.com/technical-information/speedfit-range/lldpe-tube-pe-range/'

export const TUBE_PROFILES = {
  quarter: { id: 'quarter', label: 'John Guest LLDPE 二分（1/4″）', outerDiameter: 6.35, innerDiameter: 4.318, minBendRadius: 25.4, source: SPEC_SOURCE },
  sixMillimeter: { id: 'sixMillimeter', label: 'John Guest LLDPE 公制 6 mm', outerDiameter: 6, innerDiameter: 4, minBendRadius: 25, source: SPEC_SOURCE },
  threeEighths: { id: 'threeEighths', label: 'John Guest LLDPE 三分（3/8″）', outerDiameter: 9.525, innerDiameter: 6.35, minBendRadius: 31.75, source: SPEC_SOURCE },
}

const EPS = 1e-6
const ARC_ERROR = 0.075
const CORRIDOR_ATTEMPTS = 128
const AXES = [0, 1, 2]
const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
const LEADS = [[1, 1], [2, 2], [1, 2], [2, 1], [0.5, 0.5], [3, 3], [1, 3], [3, 1]]

const add = (a, b) => a.map((v, i) => v + b[i])
const sub = (a, b) => a.map((v, i) => v - b[i])
const mul = (a, k) => a.map(v => v * k)
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const magnitude = a => Math.hypot(...a)
const unit = a => mul(a, 1 / magnitude(a))
const advance = (a, d, l) => add(a, mul(d, l))
const distance = (a, b) => magnitude(sub(a, b))
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const vector = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite)
const nonnegative = n => Number.isFinite(n) && n >= 0
const millimeters = n => `${Number(n.toFixed(2))} mm`
const sameNumber = (a, b) => Math.abs(a - b) <= EPS
const samePoint = (a, b) => distance(a, b) <= EPS

function validProfile(profile) {
  const { outerDiameter, innerDiameter, minBendRadius, clearance } = profile || {}
  return Number.isFinite(outerDiameter) && Number.isFinite(innerDiameter) &&
    Number.isFinite(minBendRadius) && innerDiameter > 0 && innerDiameter < outerDiameter &&
    minBendRadius > outerDiameter / 2 && nonnegative(clearance ?? 1)
}

function validPortLocation(port) {
  return vector(port?.position) && vector(port?.normal) && magnitude(port.normal) > EPS &&
    nonnegative(port.insertionDepth ?? 0) && nonnegative(port.straightLength ?? 0)
}

function preparePort(port) {
  return { ...port, normal: unit(port.normal), straightLength: port.straightLength ?? 0 }
}

function simplify(points) {
  const simplified = []
  for (const point of points) {
    const last = simplified.at(-1)
    if (last && distance(last, point) <= EPS) continue
    if (simplified.length > 1) {
      const previous = simplified.at(-2)
      if (dot(unit(sub(last, previous)), unit(sub(point, last))) > 1 - 1e-12) simplified.pop()
    }
    simplified.push(point)
  }
  return simplified
}

function buildGeometry(corners, start, end, radius) {
  const path = simplify(corners)
  if (path.length < 2) return { issue: '两个接口重合，无法布管' }
  const lengths = path.slice(1).map((point, i) => distance(path[i], point))
  const directions = path.slice(1).map((point, i) => unit(sub(point, path[i])))
  if (dot(directions[0], start.normal) < 1 - 1e-9 || dot(directions.at(-1), end.normal) > -1 + 1e-9) {
    return { issue: '管路必须沿两个接口的轴线直进直出', alignmentIssue: true }
  }

  const bends = [null]
  for (let i = 1; i < path.length - 1; i++) {
    const incoming = directions[i - 1]
    const outgoing = directions[i]
    const cosine = clamp(dot(incoming, outgoing), -1, 1)
    if (cosine <= -1 + 1e-10) return { issue: `第 ${i} 个转向点折返过急，请移动路径点` }
    const angle = Math.acos(cosine)
    const trim = radius * Math.tan(angle / 2)
    bends.push({ angle, trim, incoming, towardCenter: unit(sub(outgoing, mul(incoming, cosine))) })
  }
  bends.push(null)

  for (let i = 0; i < lengths.length; i++) {
    const bendAllowance = (bends[i]?.trim ?? 0) + (bends[i + 1]?.trim ?? 0)
    const leadAllowance = (i === 0 ? start.straightLength : 0) + (i === lengths.length - 1 ? end.straightLength : 0)
    const required = bendAllowance + leadAllowance
    if (required - lengths[i] > EPS) {
      return { issue: `第 ${i + 1} 段空间不足，需要 ${millimeters(required)}，当前 ${millimeters(lengths[i])}（最小弯曲半径 ${millimeters(radius)}）` }
    }
  }

  const points = [path[0]]
  const chords = []
  let length = 0
  let sampleError = 0
  function append(to, exactLength, error = 0, lead = null) {
    const from = points.at(-1)
    if (distance(from, to) > EPS) {
      chords.push({ from, to, error, at: length, length: exactLength, lead })
      points.push(to)
    }
    length += Math.max(0, exactLength)
  }

  for (let i = 1; i < path.length; i++) {
    const bend = bends[i]
    const tangentIn = bend ? advance(path[i], bend.incoming, -bend.trim) : path[i]
    const lead = i === 1 ? (bend ? 'start' : 'both') : (!bend ? 'end' : null)
    const previousTrim = bends[i - 1]?.trim ?? 0
    append(tangentIn, lengths[i - 1] - previousTrim - (bend?.trim ?? 0), 0, lead)
    if (!bend) continue

    const stepAngle = 4 * Math.asin(Math.sqrt(Math.min(1, ARC_ERROR / radius / 2)))
    const steps = clamp(Math.ceil(bend.angle / stepAngle), 2, 128)
    const increment = bend.angle / steps
    const sagitta = radius * (2 * Math.sin(increment / 4) ** 2)
    sampleError = Math.max(sampleError, sagitta)
    for (let j = 1; j <= steps; j++) {
      const angle = j * increment
      const inward = radius * (2 * Math.sin(angle / 2) ** 2)
      const onArc = advance(advance(tangentIn, bend.incoming, radius * Math.sin(angle)), bend.towardCenter, inward)
      const tangentOut = j === steps ? advance(path[i], directions[i], bend.trim) : onArc
      append(tangentOut, radius * increment, sagitta)
    }
  }
  return { points, chords, length, sampleError, corners: path.slice(1, -1) }
}

function pointSegmentDistanceSquared(point, a, b) {
  const heading = sub(b, a)
  const delta = sub(point, a)
  const lengthSquared = dot(heading, heading)
  const offset = lengthSquared > 0 ? clamp(dot(delta, heading) / lengthSquared, 0, 1) : 0
  const closest = sub(delta, mul(heading, offset))
  return dot(closest, closest)
}

function segmentDistanceSquared(a, b, c, d) {
  const u = sub(b, a)
  const v = sub(d, c)
  const w = sub(a, c)
  const uu = dot(u, u)
  const uv = dot(u, v)
  const vv = dot(v, v)
  const uw = dot(u, w)
  const vw = dot(v, w)
  const determinant = uu * vv - uv * uv
  if (determinant > 1e-12 * uu * vv) {
    const s = (uv * vw - vv * uw) / determinant
    const t = (uu * vw - uv * uw) / determinant
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
      const closest = sub(advance(w, u, s), mul(v, t))
      return dot(closest, closest)
    }
  }
  return Math.min(pointSegmentDistanceSquared(a, c, d), pointSegmentDistanceSquared(b, c, d),
    pointSegmentDistanceSquared(c, a, b), pointSegmentDistanceSquared(d, a, b))
}

function boxOf(points) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (const i of AXES) {
      min[i] = Math.min(min[i], point[i])
      max[i] = Math.max(max[i], point[i])
    }
  }
  return { min, max }
}

function boxesNear(a, b, margin) {
  for (const i of AXES) {
    if (a.min[i] > b.max[i] + margin || a.max[i] < b.min[i] - margin) return false
  }
  return true
}

function chordNearBox(a, b, min, max, radius) {
  for (const i of AXES) {
    if (Math.min(a[i], b[i]) > max[i] + radius || Math.max(a[i], b[i]) < min[i] - radius) return false
  }
  return true
}

function prepareObstacle(obstacle) {
  if (Array.isArray(obstacle.points) && obstacle.points.length >= 2 && obstacle.points.every(vector) && nonnegative(obstacle.radius)) {
    const spans = obstacle.points.slice(1).map((to, i) => ({ from: obstacle.points[i], to, ...boxOf([obstacle.points[i], to]) }))
    return { ...obstacle, spans, worldBounds: boxOf(obstacle.points),
      clearance: nonnegative(obstacle.clearance) ? obstacle.clearance : 0,
      sampleError: nonnegative(obstacle.sampleError) ? obstacle.sampleError : ARC_ERROR }
  }
  if (vector(obstacle.min) && vector(obstacle.max)) {
    const worldBounds = vector(obstacle.worldMin) && vector(obstacle.worldMax)
      ? { min: obstacle.worldMin, max: obstacle.worldMax }
      : (!obstacle.toLocal ? { min: obstacle.min, max: obstacle.max } : null)
    return { ...obstacle, worldBounds }
  }
  return null
}

// The distance to a box is a quadratic between successive crossings of its face planes.
function capsuleHitsBox(a, b, min, max, radius) {
  if (!chordNearBox(a, b, min, max, radius)) return false
  const direction = sub(b, a)
  const bounds = [0, 1]
  for (const i of AXES) {
    if (Math.abs(direction[i]) <= EPS) continue
    for (const plane of [min[i], max[i]]) {
      const t = (plane - a[i]) / direction[i]
      if (t > 0 && t < 1) bounds.push(t)
    }
  }
  bounds.sort((a, b) => a - b)
  for (let j = 0; j < bounds.length - 1; j++) {
    const lo = bounds[j]
    const hi = bounds[j + 1]
    const midpoint = advance(a, direction, (lo + hi) / 2)
    const active = AXES.filter(i => midpoint[i] < min[i] || midpoint[i] > max[i])
    let quadratic = 0
    let linear = 0
    for (const i of active) {
      const plane = midpoint[i] < min[i] ? min[i] : max[i]
      quadratic += direction[i] ** 2
      linear += direction[i] * (a[i] - plane)
    }
    const nearest = advance(a, direction, quadratic > 0 ? clamp(-linear / quadratic, lo, hi) : lo)
    const delta = nearest.map((value, i) => value - clamp(value, min[i], max[i]))
    if (dot(delta, delta) < (radius - EPS) ** 2) return true
  }
  return false
}

export function tubeOccupiesVolume(route, obstacle) {
  if (!validTubePoints(route.points) || !validProfile(route.profile)) return false
  const radius = route.profile.outerDiameter / 2 + (route.profile.clearance ?? 1) + (route.sampleError ?? ARC_ERROR)
  const bounds = { min: obstacle.worldMin, max: obstacle.worldMax }
  if (!boxesNear(boxOf(route.points), bounds, radius)) return false
  return route.points.slice(1).some((end, index) => {
    const start = route.points[index]
    return chordNearBox(start, end, bounds.min, bounds.max, radius)
      && capsuleHitsBox(obstacle.toLocal(start), obstacle.toLocal(end), obstacle.min, obstacle.max, radius)
  })
}

function checkCollisions(geometry, start, end, obstacles, bodyRadius, clearance) {
  const box = boxOf(geometry.points)
  const nearby = obstacles.filter(o => !o.worldBounds ||
    boxesNear(box, o.worldBounds, bodyRadius + Math.max(clearance, o.clearance || 0) + geometry.sampleError
      + (o.radius || 0) + (o.sampleError || 0)))
  for (const chord of geometry.chords) {
    const margin = bodyRadius + clearance + chord.error
    for (const obstacle of nearby) {
      const gap = obstacle.spans ? bodyRadius + chord.error + Math.max(clearance, obstacle.clearance)
        + obstacle.radius + obstacle.sampleError : margin
      if (obstacle.worldBounds && !chordNearBox(chord.from, chord.to, obstacle.worldBounds.min, obstacle.worldBounds.max, gap)) continue
      if (obstacle.spans) {
        for (const span of obstacle.spans) {
          if (chordNearBox(chord.from, chord.to, span.min, span.max, gap) &&
              segmentDistanceSquared(chord.from, chord.to, span.from, span.to) < gap ** 2) {
            return `管路与${obstacle.name || '另一根管路'}的间隙不足`
          }
        }
        continue
      }

      const skipStart = start.componentId != null && obstacle.id === start.componentId && (chord.lead === 'start' || chord.lead === 'both')
      const skipEnd = end.componentId != null && obstacle.id === end.componentId && (chord.lead === 'end' || chord.lead === 'both')
      // The tube can touch its own socket mouth. The rest of the component is still checked.
      const from = skipStart ? advance(chord.from, start.normal, margin) : chord.from
      const to = skipEnd ? advance(chord.to, end.normal, margin) : chord.to
      if (chord.length <= (Number(skipStart) + Number(skipEnd)) * margin) continue
      const localFrom = obstacle.toLocal ? obstacle.toLocal(from) : from
      const localTo = obstacle.toLocal ? obstacle.toLocal(to) : to
      if (capsuleHitsBox(localFrom, localTo, obstacle.min, obstacle.max, margin)) {
        return `管路与${obstacle.name || (obstacle.cabinetBoundary && obstacle.id) || '元件或机箱'}的间隙不足`
      }
    }
  }

  // Neighboring sections of the same sweep meet at sample boundaries by design.
  const nearAlongTube = Math.PI * bodyRadius
  for (const [i, first] of geometry.chords.entries()) {
    const bounds = boxOf([first.from, first.to])
    for (let j = i + 2; j < geometry.chords.length; j++) {
      const second = geometry.chords[j]
      if (second.at - first.at - first.length <= nearAlongTube) continue
      const limit = 2 * bodyRadius + first.error + second.error
      if (chordNearBox(second.from, second.to, bounds.min, bounds.max, limit) &&
          segmentDistanceSquared(first.from, first.to, second.from, second.to) < limit ** 2) {
        return '管路与自身相交，请调整路径点'
      }
    }
  }
  return ''
}

function sharedCorner(start, end) {
  const cosine = dot(start.normal, end.normal)
  if (Math.abs(cosine) >= 1 - EPS) return null
  const displacement = sub(end.position, start.position)
  const a = dot(displacement, start.normal)
  const b = dot(displacement, end.normal)
  const common = 1 - cosine ** 2
  const s = (a - b * cosine) / common
  const t = (a * cosine - b) / common
  const point = advance(start.position, start.normal, s)
  return s > 0 && t > 0 && distance(point, advance(end.position, end.normal, t)) <= EPS ? point : null
}

function detourCoordinates(a, b, axis, obstacles, radius, margin) {
  const lo = Math.min(a[axis], b[axis])
  const hi = Math.max(a[axis], b[axis])
  const coordinates = [lo - 2 * radius, hi + 2 * radius, lo - 4 * radius, hi + 4 * radius]
  for (const obstacle of obstacles) {
    if (obstacle.worldBounds) {
      const { min, max } = obstacle.worldBounds
      coordinates.push(min[axis] - radius - margin, max[axis] + radius + margin)
    }
  }
  return [...new Set(coordinates)].sort((x, y) => Math.abs(x - (lo + hi) / 2) - Math.abs(y - (lo + hi) / 2)).slice(0, 12)
}

function twoAxisCorridors(start, end, leads, obstacles, radius, margin) {
  const candidates = []
  const doubleBend = 2 * radius - EPS
  for (const [a, b] of leads.slice(0, 4)) {
    const offsets = AXES.map(axis => detourCoordinates(a, b, axis, obstacles, radius, margin)
      .filter(value => Math.min(Math.abs(value - a[axis]), Math.abs(value - b[axis])) >= doubleBend)
      .slice(0, 6))
    for (const bridge of AXES) {
      if (Math.abs(b[bridge] - a[bridge]) < doubleBend) continue
      const [x, y] = AXES.filter(axis => axis !== bridge)
      for (const xPosition of offsets[x]) {
        for (const yPosition of offsets[y]) {
          const length = distance(start.position, a) + distance(end.position, b) + Math.abs(b[bridge] - a[bridge])
            + Math.abs(xPosition - a[x]) + Math.abs(xPosition - b[x])
            + Math.abs(yPosition - a[y]) + Math.abs(yPosition - b[y])
          candidates.push({ a, b, x, y, xPosition, yPosition, length })
        }
      }
    }
  }
  return candidates.sort((a, b) => a.length - b.length).slice(0, CORRIDOR_ATTEMPTS / 4)
}

function corridorCorners(point, corridor) {
  const { x, y, xPosition, yPosition } = corridor
  const xFirst = [...point]
  xFirst[x] = xPosition
  const yFirst = [...point]
  yFirst[y] = yPosition
  const both = [...xFirst]
  both[y] = yPosition
  return [[xFirst, both], [yFirst, both]]
}

function cabinetApproachIssue(port, opposite, label, obstacles, radius, margin) {
  for (const obstacle of obstacles) {
    const wall = obstacle.cabinetBoundary
    if (!wall) continue
    const initialHeading = port.normal[wall.axis] * wall.direction
    if (initialHeading <= EPS) continue
    const finalHeading = Math.max(0, -opposite.normal[wall.axis] * wall.direction)
    // A tube must travel outward before changing its heading. The fastest
    // turn allowed by the profile still consumes this wall-normal distance.
    const lateral = heading => Math.sqrt(Math.max(0, 1 - heading ** 2))
    const turn = radius * Math.max(0, lateral(finalHeading) - lateral(initialHeading))
    const required = port.straightLength * initialHeading + turn + margin
    const room = (wall.position - port.position[wall.axis]) * wall.direction
    if (room + EPS < required) {
      return `${label}接口朝向${obstacle.name || obstacle.id}，距该边界 ${millimeters(room)}，出管和转向至少需要 ${millimeters(required)}`
    }
  }
  return ''
}

export function solveTubeRoute({ start, end, profile, waypoints, obstacles = [] }) {
  const radius = profile?.minBendRadius
  const diameter = profile?.outerDiameter
  const clearance = profile?.clearance ?? 1
  const manual = Array.isArray(waypoints) && waypoints.length > 0
  const pathControls = manual ? waypoints : []
  const invalid = (issue, geometry) => ({
    valid: false, issues: [issue], points: geometry?.points ?? [],
    length: null, cutLength: null, waypoints: pathControls, minBendRadius: radius ?? null,
  })
  if (!validProfile(profile)) {
    return invalid('请填写有效的管外径、内径、最小弯曲半径和装配间隙')
  }
  for (const port of [start, end]) {
    if (!validPortLocation(port)) return invalid('接口坐标、方向或插入尺寸无效')
    if (port.fitting === 'thread') return invalid('螺纹接口需先安装匹配的快接转接头')
    if (port.medium === 'electric') return invalid('电气端子不能连接水管')
    if (!Number.isFinite(port.outerDiameter) || Math.abs(port.outerDiameter - diameter) > 0.01) {
      return invalid(`接口与 ${millimeters(diameter)} 管外径不匹配，请更换管材规格或使用变径接头`)
    }
  }
  if (pathControls.some(p => !vector(p))) return invalid('路径点坐标无效')

  start = preparePort(start)
  end = preparePort(end)
  const bodyRadius = diameter / 2
  const obstaclesToCheck = obstacles.map(prepareObstacle).filter(Boolean)
  if (!manual) {
    const margin = bodyRadius + clearance
    const wallIssue = cabinetApproachIssue(start, end, '起点', obstaclesToCheck, radius, margin)
      || cabinetApproachIssue(end, start, '终点', obstaclesToCheck, radius, margin)
    if (wallIssue) return invalid(`${wallIssue}。请移开或旋转该元件。`)
  }
  let best = null
  let preview = null
  let issue = ''
  function tryRoute(corners) {
    const geometry = buildGeometry(corners, start, end, radius)
    if (geometry.issue) {
      if (!geometry.alignmentIssue) issue ||= geometry.issue
      return
    }
    if (best && (geometry.length >= best.length - EPS)) return
    const collision = checkCollisions(geometry, start, end, obstaclesToCheck, bodyRadius, clearance)
    if (collision) {
      if (!preview || geometry.length < preview.length) { preview = geometry; issue = collision }
      return
    }
    best = { ...geometry, originalCorners: corners.slice(1, -1) }
  }

  if (manual) {
    const exact = buildGeometry([start.position, ...pathControls, end.position], start, end, radius)
    const firstDirection = distance(start.position, pathControls[0]) > EPS ? unit(sub(pathControls[0], start.position)) : null
    const finalDirection = distance(end.position, pathControls.at(-1)) > EPS ? unit(sub(pathControls.at(-1), end.position)) : null
    if (firstDirection && finalDirection && dot(firstDirection, start.normal) > 1 - 1e-9 && dot(finalDirection, end.normal) > 1 - 1e-9) {
      if (exact.issue) return invalid(exact.issue)
      tryRoute([start.position, ...pathControls, end.position])
    } else {
      for (const [s, e] of LEADS) {
        const a = advance(start.position, start.normal, start.straightLength + radius * s)
        const b = advance(end.position, end.normal, end.straightLength + radius * e)
        tryRoute([start.position, a, ...pathControls, b, end.position])
      }
    }
  } else {
    tryRoute([start.position, end.position])
    const shared = sharedCorner(start, end)
    if (!best && shared) tryRoute([start.position, shared, end.position])
    const leads = LEADS.map(([s, e]) => [
      advance(start.position, start.normal, start.straightLength + radius * s),
      advance(end.position, end.normal, end.straightLength + radius * e),
    ])
    if (!best) for (const [a, b] of leads) tryRoute([start.position, a, b, end.position])
    if (!best) {
      for (const [a, b] of leads) {
        for (const order of ORDERS) {
          const mid1 = [...a]
          mid1[order[0]] = b[order[0]]
          const mid2 = [...mid1]
          mid2[order[1]] = b[order[1]]
          tryRoute([start.position, a, mid1, mid2, b, end.position])
        }
      }
    }
    if (!best) {
      for (const [a, b] of leads.slice(0, 4)) {
        for (const axis of AXES) {
          for (const coordinate of detourCoordinates(a, b, axis, obstaclesToCheck, radius, bodyRadius + clearance)) {
            const mid1 = [...a]
            const mid2 = [...b]
            mid1[axis] = coordinate
            mid2[axis] = coordinate
            tryRoute([start.position, a, mid1, mid2, b, end.position])
          }
        }
      }
    }
    if (!best) {
      for (const corridor of twoAxisCorridors(start, end, leads, obstaclesToCheck, radius, bodyRadius + clearance)) {
        const { a, b } = corridor
        for (const entry of corridorCorners(a, corridor)) {
          for (const exit of corridorCorners(b, corridor)) {
            tryRoute([start.position, a, ...entry, ...exit.toReversed(), b, end.position])
          }
        }
        if (best) break
      }
    }
  }
  if (!best) {
    const detail = issue || '接口朝向使候选路径无法直进直出'
    return invalid(manual ? detail : `当前摆位的自动搜索未找到可安装路径。${preview ? '最接近的候选中，' : ''}${detail}。可调整接口朝向、位置或路径点。`, preview)
  }
  return {
    valid: true,
    issues: [],
    points: best.points,
    length: best.length,
    cutLength: best.length + (start.insertionDepth ?? 0) + (end.insertionDepth ?? 0),
    waypoints: manual ? pathControls : best.corners,
    corners: best.originalCorners,
    minBendRadius: radius,
    sampleError: best.sampleError,
  }
}

function copyLockPort(port) {
  return {
    position: [...port.position],
    normal: [...port.normal],
    componentId: port.componentId ?? null,
    id: port.id ?? null,
    medium: port.medium ?? 'water',
    fitting: port.fitting ?? null,
    outerDiameter: port.outerDiameter,
    insertionDepth: port.insertionDepth ?? 0,
    straightLength: port.straightLength ?? 0,
  }
}

const pointList = points => Array.isArray(points) && points.every(vector)
const validTubePoints = points => pointList(points) && points.length >= 2
const positiveLength = length => Number.isFinite(length) && length > EPS

export function createTubeLock(route) {
  if (!route?.valid || !validProfile(route.profile) || !validTubePoints(route.points) ||
      !pointList(route.corners) || !positiveLength(route.length) || !positiveLength(route.cutLength) ||
      !nonnegative(route.sampleError) || !validPortLocation(route.start) || !validPortLocation(route.end)) return null
  return {
    version: 1,
    start: copyLockPort(route.start),
    end: copyLockPort(route.end),
    profile: { ...route.profile },
    corners: route.corners.map(point => [...point]),
    points: route.points.map(point => [...point]),
    length: route.length,
    cutLength: route.cutLength,
    sampleError: route.sampleError,
  }
}

export function tubeLockObstacle(lock, id, name) {
  if (!validTubePoints(lock?.points) || !validProfile(lock?.profile)) return null
  return {
    id, name, points: lock.points, radius: lock.profile.outerDiameter / 2,
    clearance: lock.profile.clearance ?? 1,
    sampleError: nonnegative(lock.sampleError) ? lock.sampleError : ARC_ERROR,
  }
}

function lockPortIssue(saved, current, label) {
  if (!validPortLocation(current)) return `${label}接口缺失或尺寸无效`
  if (!samePoint(saved.position, current.position) || !samePoint(unit(saved.normal), unit(current.normal))) {
    return `${label}接口的位置或朝向已改变`
  }
  const now = copyLockPort(current)
  if (saved.componentId !== now.componentId || saved.id !== now.id || saved.fitting !== now.fitting ||
      saved.medium !== now.medium || !sameNumber(saved.outerDiameter, now.outerDiameter) ||
      !sameNumber(saved.insertionDepth, now.insertionDepth) || !sameNumber(saved.straightLength, now.straightLength)) {
    return `${label}接口的规格已改变`
  }
  return ''
}

export function validateTubeLock({ lock, start, end, profile, obstacles = [] }) {
  const savedProfile = validProfile(lock?.profile) ? lock.profile : profile
  const savedPoints = validTubePoints(lock?.points) ? lock.points : []
  const fixed = {
    locked: true, profile: savedProfile, points: savedPoints, waypoints: [],
    length: positiveLength(lock?.length) ? lock.length : null,
    cutLength: positiveLength(lock?.cutLength) ? lock.cutLength : null,
    sampleError: nonnegative(lock?.sampleError) ? lock.sampleError : ARC_ERROR,
    minBendRadius: savedProfile?.minBendRadius ?? null,
  }
  const unreadable = { ...fixed, valid: false, issues: ['锁定的管形数据不完整或已损坏，请复核这根管路'] }
  if (lock?.version !== 1 || !validProfile(lock.profile) || !savedPoints.length || !pointList(lock.corners) ||
      !validPortLocation(lock.start) || !validPortLocation(lock.end) || fixed.length == null ||
      fixed.cutLength == null || !nonnegative(lock.sampleError)) return unreadable

  const savedStart = preparePort(lock.start)
  const savedEnd = preparePort(lock.end)
  const radius = savedProfile.minBendRadius
  const geometry = buildGeometry([savedStart.position, ...lock.corners, savedEnd.position], savedStart, savedEnd, radius)
  const expectedCut = geometry.length + (lock.start.insertionDepth ?? 0) + (lock.end.insertionDepth ?? 0)
  if (geometry.issue || !sameNumber(geometry.length, lock.length) || !sameNumber(expectedCut, lock.cutLength) ||
      !sameNumber(geometry.sampleError, lock.sampleError) || geometry.points.length !== savedPoints.length ||
      !geometry.points.every((point, i) => samePoint(point, savedPoints[i]))) return unreadable

  const startIssue = lockPortIssue(lock.start, start, '起点')
  const endIssue = lockPortIssue(lock.end, end, '终点')
  const issues = [startIssue, endIssue].filter(Boolean)
  if (!validProfile(profile) || !['outerDiameter', 'innerDiameter', 'minBendRadius'].every(key => sameNumber(savedProfile[key], profile[key])) ||
      !sameNumber(savedProfile.clearance ?? 1, profile.clearance ?? 1)) issues.push('管材规格或装配间隙已改变')
  const collision = checkCollisions(geometry,
    startIssue ? { ...savedStart, componentId: null } : savedStart,
    endIssue ? { ...savedEnd, componentId: null } : savedEnd,
    obstacles.map(prepareObstacle).filter(Boolean), savedProfile.outerDiameter / 2, savedProfile.clearance ?? 1)
  if (collision) issues.push(collision)
  return { ...fixed, valid: !issues.length, issues }
}
