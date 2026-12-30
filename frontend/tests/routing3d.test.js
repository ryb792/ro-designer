import assert from 'node:assert/strict'
import test from 'node:test'
import { createTubeLock, solveTubeRoute, tubeLockObstacle, TUBE_PROFILES, validateTubeLock } from '../src/routing3d.js'

const profile = TUBE_PROFILES.quarter
const port = (position, normal, extra = {}) => ({
  position, normal, insertionDepth: 12, straightLength: 10, outerDiameter: profile.outerDiameter, ...extra,
})
const line = {
  start: port([0, 0, 0], [1, 0, 0]),
  end: port([300, 0, 0], [-1, 0, 0]),
  profile,
}

test('a straight route includes the insertion depths in its cut length', () => {
  const route = solveTubeRoute(line)
  assert.equal(route.valid, true)
  assert.deepEqual(route.points, [[0, 0, 0], [300, 0, 0]])
  assert.equal(route.length, 300)
  assert.equal(route.cutLength, 324)
})

test('quarter-inch, three-eighths-inch and metric profiles retain their own dimensions', () => {
  assert.equal(TUBE_PROFILES.threeEighths.outerDiameter, 9.525)
  assert.equal(TUBE_PROFILES.threeEighths.minBendRadius, 31.75)
  const route = solveTubeRoute({ ...line, end: { ...line.end, outerDiameter: TUBE_PROFILES.sixMillimeter.outerDiameter } })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /不匹配/)
  assert.match(solveTubeRoute({ ...line, end: { ...line.end, fitting: 'thread' } }).issues[0], /转接头/)
})

test('a right-angle bend uses circular geometry and exact arc length', () => {
  const route = solveTubeRoute({
    ...line,
    end: port([100, 100, 0], [0, -1, 0]),
  })
  const radius = profile.minBendRadius
  assert.equal(route.valid, true)
  assert.ok(Math.abs(route.length - (200 - 2 * radius + radius * Math.PI / 2)) < 1e-9)
  assert.deepEqual(route.waypoints, [[100, 0, 0]])
  for (const [x, y, z] of route.points.slice(1, -1)) {
    assert.ok(Math.abs(Math.hypot(x - (100 - radius), y - radius) - radius) < 1e-9)
    assert.equal(z, 0)
  }
})

test('manual corners cannot consume the same straight segment twice', () => {
  const route = solveTubeRoute({
    ...line,
    end: port([200, 20, 0], [-1, 0, 0]),
    waypoints: [[100, 0, 0], [100, 20, 0]],
  })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /50.8 mm/)
  assert.equal(route.cutLength, null)
})

test('start and end straight lead lengths are both required', () => {
  const route = solveTubeRoute({
    ...line,
    end: port([55, 65, 0], [0, -1, 0]),
    start: { ...line.start, straightLength: 45 },
    waypoints: [[55, 0, 0]],
  })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /70.4 mm/)
})

test('the regular route finds both skew and same-facing port paths', () => {
  for (const end of [port([160, 80, 150], [0, 0, -1]), port([0, 120, 0], [1, 0, 0])]) {
    const route = solveTubeRoute({ ...line, end })
    assert.equal(route.valid, true, route.issues.join('\n'))
    assert.deepEqual(route.points[0], line.start.position)
    assert.deepEqual(route.points.at(-1), end.position)
    assert.ok(route.points[1][0] >= 10)
  }
})

test('automatic routes detour around a blocked straight connection', () => {
  const obstacles = [{ id: 'body', min: [130, -20, -20], max: [170, 20, 20] }]
  const route = solveTubeRoute({ ...line, obstacles })
  assert.equal(route.valid, true, route.issues.join('\n'))
  assert.ok(route.length > 300)
  assert.ok(route.points.some((point, i) => {
    const next = route.points[i + 1]
    return next && point[0] < 130 && next[0] > 170 &&
      ((Math.abs(point[1]) > 20 && point[1] === next[1]) || (Math.abs(point[2]) > 20 && point[2] === next[2]))
  }))
  const sameRoute = solveTubeRoute({ ...line, obstacles, waypoints: route.waypoints })
  assert.equal(sameRoute.valid, true, sameRoute.issues.join('\n'))
  assert.equal(sameRoute.length, route.length)
})

test('automatic routing finds a three-dimensional corridor around perpendicular obstructions', () => {
  const obstacles = [
    { name: '纵向障碍', min: [90, -190, -35], max: [125, 190, 35] },
    { name: '横向障碍', min: [140, -35, -190], max: [175, 35, 190] },
  ]
  for (const axis of [1, 2]) {
    const lower = [500, 500, 500]
    lower[axis] = -177
    const upper = [-500, -500, -500]
    upper[axis] = 177
    obstacles.push({ min: [-500, -500, -500], max: lower }, { min: upper, max: [500, 500, 500] })
  }

  const connection = { ...line, obstacles }
  const { route, lock } = lockedRoute(connection)
  assert.equal(route.minBendRadius, profile.minBendRadius)
  assert.ok(route.points.some(([x, y, z], index) => {
    const next = route.points[index + 1]
    return x < 90 && next?.[0] > 175 && Math.abs(y) > 35 && Math.abs(z) > 35
      && next[1] === y && next[2] === z
  }))
  assert.equal(validateTubeLock({ ...connection, lock }).valid, true)
})

test('a port pointed into a sidewall reports the measured shortfall before searching', () => {
  const obstacles = [{ id: '柜体左壁', min: [-1000, -1000, -1000], max: [-380, 1000, 1000],
    cabinetBoundary: { axis: 0, direction: -1, position: -380 } }]
  const start = port([-345.1, 477.5, 137.36], [-1, 0, 0], { straightLength: 12 })
  const end = port([-362.7, 477.5, 84.72], [0, 0, 1])
  const route = solveTubeRoute({ start, end, profile, obstacles })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /起点接口朝向柜体左壁.*34\.9 mm.*41\.5\d mm/)
  assert.equal(route.cutLength, null)
  const straight = solveTubeRoute({ ...line, obstacles: [{ min: [325, -1000, -1000], max: [1000, 1000, 1000],
    cabinetBoundary: { axis: 0, direction: 1, position: 325 } }] })
  assert.equal(straight.valid, true)
  assert.equal(straight.length, 300)
})

test('manual path checks an obstacle on the arc and preserves its edited corners', () => {
  const waypoints = [[100, 0, 0]]
  const route = solveTubeRoute({
    ...line,
    end: port([100, 100, 0], [0, -1, 0]),
    waypoints,
    obstacles: [{ name: '卡扣', min: [91, 6, -1], max: [94, 9, 1] }],
  })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /卡扣/)
  assert.deepEqual(route.waypoints, waypoints)
  assert.ok(route.points.length > 2)
})

test('clearance checks a rotated obstacle and clips only its own port mouth', () => {
  const start = { ...line.start, componentId: 'inlet' }
  const portBox = { id: 'inlet', min: [-20, -10, -10], max: [0, 10, 10] }
  const waypoints = [[100, 0, 0]]
  const connection = { ...line, start, waypoints, obstacles: [portBox] }
  assert.equal(solveTubeRoute(connection).valid, true)

  const rotated = {
    name: '旋转后的泵', min: [-3, -10, -2], max: [3, 10, 2],
    toLocal: ([x, y, z]) => [(x - 140 + y - 4) / Math.SQRT2, (y - 4 - (x - 140)) / Math.SQRT2, z],
  }
  const route = solveTubeRoute({ ...connection, obstacles: [portBox, rotated] })
  assert.equal(route.valid, false)
  assert.match(route.issues[0], /旋转后的泵/)
})

test('nonadjacent parts of a pipe cannot cross itself or another tube', () => {
  const self = solveTubeRoute({
    start: port([-150, 0, 0], [1, 0, 0]),
    end: port([0, -150, 0], [0, 1, 0]),
    profile,
    waypoints: [[150, 0, 0], [150, 150, 0], [0, 150, 0]],
  })
  assert.equal(self.valid, false)
  assert.match(self.issues[0], /自身相交/)
  const other = solveTubeRoute({
    ...line,
    waypoints: [[100, 0, 0]],
    obstacles: [{ id: 'other', points: [[150, 20, 0], [150, -20, 0]], radius: 3.175 }],
  })
  assert.equal(other.valid, false)
  assert.match(other.issues[0], /另一根管路/)
})

function lockedRoute(connection) {
  const route = solveTubeRoute(connection)
  assert.equal(route.valid, true, route.issues.join('\n'))
  const lock = createTubeLock({ ...route, start: connection.start, end: connection.end, profile: connection.profile })
  assert.ok(lock)
  return { route, lock: JSON.parse(JSON.stringify(lock)) }
}

test('a lock round-trips the exact pipe, including generated lead corners', () => {
  const connection = { ...line, end: port([250, 110, 0], [-1, 0, 0]), waypoints: [[100, 110, 0]] }
  const { route, lock } = lockedRoute(connection)
  assert.notDeepEqual(lock.corners, connection.waypoints)
  const result = validateTubeLock({ ...connection, lock })
  assert.equal(result.valid, true, result.issues.join('\n'))
  assert.equal(result.locked, true)
  assert.deepEqual(result.points, route.points)
  assert.equal(result.length, route.length)
  assert.equal(result.cutLength, route.cutLength)
})

test('changes to the position, direction, insertion depth or material mark the fixed pipe for review', () => {
  const { route, lock } = lockedRoute(line)
  const variants = [
    { replacement: { end: { ...line.end, position: [350, 0, 0] } }, warning: /位置或朝向/ },
    { replacement: { start: { ...line.start, normal: [0, 0, 1] } }, warning: /位置或朝向/ },
    { replacement: { end: { ...line.end, insertionDepth: 14 } }, warning: /接口的规格/ },
    { replacement: { end: undefined }, warning: /接口缺失/ },
    { replacement: { profile: { ...profile, innerDiameter: 4.1 } }, warning: /管材规格/ },
  ]
  for (const { replacement, warning } of variants) {
    const result = validateTubeLock({ ...line, ...replacement, lock })
    assert.equal(result.valid, false)
    assert.equal(result.locked, true)
    assert.ok(result.issues.some(issue => warning.test(issue)))
    assert.deepEqual(result.points, route.points)
    assert.equal(result.cutLength, route.cutLength)
    assert.equal(result.profile.innerDiameter, profile.innerDiameter)
  }
  assert.equal(validateTubeLock({ ...line, lock }).valid, true)
})

test('obstructions mark a locked pipe for review without taking an available detour', () => {
  const { route, lock } = lockedRoute(line)
  const obstacles = [{ id: 'body', name: '移入的泵', min: [130, -20, -20], max: [170, 20, 20] }]
  const detour = solveTubeRoute({ ...line, obstacles })
  assert.ok(detour.valid && detour.cutLength > route.cutLength)
  const result = validateTubeLock({ ...line, lock, obstacles })
  assert.equal(result.valid, false)
  assert.match(result.issues[0], /移入的泵/)
  assert.deepEqual(result.points, route.points)
  assert.equal(result.cutLength, route.cutLength)

  const perpendicular = { ...line, start: port([150, -150, 0], [0, 1, 0]), end: port([150, 150, 0], [0, -1, 0]) }
  const { lock: crossing } = lockedRoute(perpendicular)
  const blocked = validateTubeLock({ ...line, lock, obstacles: [tubeLockObstacle(crossing, 'existing', '已裁管路')] })
  assert.equal(blocked.valid, false)
  assert.match(blocked.issues[0], /已裁管路/)
})

test('neighboring tubes honor the greater clearance even when it belongs to the already locked tube', () => {
  const { lock } = lockedRoute({ ...line, profile: { ...profile, clearance: 4 } })
  const obstacle = tubeLockObstacle(lock, 'existing', '高间隙管路')
  const neighbor = y => solveTubeRoute({ ...line, start: port([0, y, 0], [1, 0, 0]),
    end: port([300, y, 0], [-1, 0, 0]), waypoints: [[150, y, 0]], obstacles: [obstacle] })

  assert.match(neighbor(9).issues[0], /高间隙管路/)
  assert.equal(neighbor(11).valid, true)
})

test('a malformed lock cannot silently acquire a different valid shape or cut length', () => {
  const { lock } = lockedRoute(line)
  const result = validateTubeLock({ ...line, lock: { ...lock, cutLength: lock.cutLength + 40 } })
  assert.equal(result.locked, true)
  assert.equal(result.valid, false)
  assert.equal(result.cutLength, lock.cutLength + 40)
  assert.match(result.issues[0], /数据不完整或已损坏/)
})
