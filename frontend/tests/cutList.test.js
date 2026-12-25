import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCutList, cutListCsv, nominalTubePrice } from '../src/cutList.js'
import { TUBE_PROFILES } from '../src/routing3d.js'

const tube = (id, a, b, extra = {}) => ({
  edge: { id }, start: { componentId: a, id: 'out', label: '出水' }, end: { componentId: b, id: 'in', label: '进水' },
  profile: TUBE_PROFILES.quarter, valid: true, cutLength: 345.25, ...extra,
})
const node = (id, name) => ({ id, data: { compId: 'fixture', compDef: { name } } })

test('the route identifier survives reordered routes and renamed components', () => {
  const nodes = [node('tank', '桶'), node('tee-1', '三通'), node('tee-2', '三通'), node('faucet', '龙头')]
  const first = tube('edge-a', 'tank', 'tee-1')
  const second = tube('edge-b', 'tee-2', 'faucet')
  const { rows } = buildCutList(nodes, { first, second })
  assert.equal(rows[0].to, '三通 #1 · 进水')
  assert.equal(rows[1].from, '三通 #2 · 出水')
  assert.notEqual(rows[0].tag, rows[1].tag)
  const named = { ...second, start: { ...second.start, componentLabel: '排污侧' } }
  const reordered = buildCutList(nodes, { second: named, first })
  assert.equal(reordered.rows[0].tag, rows[1].tag)
  assert.equal(reordered.rows[0].from, '排污侧 · 出水')
})

test('stock groups distinguish actual internal diameter and bend radius, excluding drafts', () => {
  const nodes = [node('a', '进水'), node('b', '泵')]
  const first = tube('edge-a', 'a', 'b')
  const second = tube('edge-b', 'a', 'b', { profile: { ...first.profile, innerDiameter: 4 } })
  const third = tube('edge-c', 'a', 'b', { profile: { ...first.profile, minBendRadius: 30 } })
  const draft = tube('edge-d', 'b', 'a', { valid: false, cutLength: null })
  const next = tube('edge-e', 'b', 'a', { cutLength: 800 })
  const result = buildCutList(nodes, { first, second, third, draft, next })
  assert.equal(result.draftCount, 1)
  assert.deepEqual(result.groups.map(group => [group.count, group.cutLength]), [[1, 345.25], [2, 1145.25], [1, 345.25]])
  assert.deepEqual(result.groups.map(nominalTubePrice), [null, 1, null])
  assert.ok(!cutListCsv(result.rows).includes('edge-d'))
})

test('a conflicting lock keeps its original dimension for review only', () => {
  const nodes = [node('a', '进水'), node('b', '泵')]
  const locked = tube('ready-lock', 'a', 'b', { locked: true, cutLength: 280 })
  const blocked = tube('blocked-lock', 'b', 'a', { locked: true, valid: false, cutLength: 610 })
  const draft = tube('ordinary-draft', 'a', 'b', { valid: false, cutLength: null })
  const result = buildCutList(nodes, { locked, blocked, draft })
  assert.equal(result.draftCount, 2)
  assert.equal(result.lockedConflictCount, 1)
  assert.equal(result.rows[0].locked, true)
  assert.equal(result.rows[0].cutLength, 280)
  assert.equal(result.rows[1].cutLength, null)
  assert.equal(result.rows[1].originalCutLength, 610)
  assert.equal(result.rows[2].originalCutLength, null)
  assert.deepEqual(result.groups.map(group => [group.count, group.cutLength]), [[1, 280]])
  assert.match(cutListCsv(result.rows), /"280\.0","ready-lock"/)
  assert.doesNotMatch(cutListCsv(result.rows), /610|blocked-lock|ordinary-draft/)
})

test('CSV retains Chinese text and protects user-entered spreadsheet formulas and quotes', () => {
  const route = tube('route-id', 'a', 'b', {
    start: { componentId: 'a', label: '出水', componentLabel: '  =1+1' },
    end: { componentId: 'b', label: '进水', componentLabel: '后置"滤芯"' },
  })
  const csv = cutListCsv(buildCutList([], { route }).rows)
  assert.equal(csv[0], '\uFEFF')
  assert.match(csv, /"'  =1\+1 · 出水","后置""滤芯"" · 进水"/)
  assert.match(csv, /,"345\.3","route-id"\r\n$/)
})
