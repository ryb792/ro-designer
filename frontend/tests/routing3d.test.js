import assert from 'node:assert/strict'
import test from 'node:test'
import { solveTubeRoute, TUBE_PROFILES } from '../src/routing3d.js'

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
