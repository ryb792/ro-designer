import assert from 'node:assert/strict'
import test from 'node:test'
import { copyModel, curveWarnings, importModels, modelsJson, sourceLink } from '../src/componentModelData.js'

const measured = {
  id: 'workshop.pump-A', component_type: 'pump', manufacturer: '', model: '工作台增压泵 A',
  source_kind: 'measured', source: '工作台原始记录 A', version: '2026-12-28',
  params: { pump_curve: [[0, 6.2], [0.38, 4], [0.5, 0]], on: false },
  units: { pump_curve: 'L/min, bar', temperature_c: '°C' },
  ranges: { flow_lmin: [0, 0.5], temperature_c: [null, 35] }, notes: '仅本设备测得。',
}

test('component model JSON preserves units, null limits, nested curves and provenance', () => {
  const parsed = importModels(`\uFEFF${modelsJson([measured])}`, [])
  assert.deepEqual(parsed, [measured])
})

test('copies and imported duplicates never modify an existing or built-in entry', () => {
  const builtin = { ...measured, builtin: true }
  const copy = copyModel(builtin)
  assert.notEqual(copy.id, measured.id)
  assert.equal(copy.builtin, undefined)
  assert.equal(copy.model, `${measured.model}（副本）`)
  copy.params.pump_curve[0][1] = 5
  assert.equal(measured.params.pump_curve[0][1], 6.2)
  let next = 0
  const imported = importModels(JSON.stringify([builtin, builtin]), [builtin], () => `user-copy-${++next}`)
  assert.deepEqual(imported.map(item => item.id), ['user-copy-1', 'user-copy-2'])
  assert(imported.every(item => !Object.hasOwn(item, 'builtin')))
})

test('rejects unsafe links, fake manufacturer sources, bad range ordering and unknown file version', () => {
  assert.equal(sourceLink('javascript:alert(1)'), null)
  assert.equal(sourceLink('https://user:password@example.org/pdf'), null)
  assert.throws(() => modelsJson([{ ...measured, manufacturer: '厂家', source_kind: 'manufacturer' }]), /可核查/)
  assert.throws(() => modelsJson([{ ...measured, ranges: { flow_lmin: [2, 1] } }]), /上下限无效/)
  assert.throws(() => importModels(JSON.stringify({ schema: 'ro-designer-component-models', version: 2, models: [measured] }), []), /不受支持/)
})

test('curve editing checks flow order, physical monotonicity and loss at zero flow', () => {
  assert.deepEqual(curveWarnings([['0', '8'], ['1', '4']], 'pump_curve'), [])
  assert.equal(curveWarnings([[0, 8], [0, 9]], 'pump_curve').length, 2)
  assert.equal(curveWarnings([[0, null], [1, 0.25]], 'loss_curve').length, 1)
  assert.equal(curveWarnings([[0, 0.2], [1, 0.25]], 'loss_curve').length, 1)
  assert.deepEqual(curveWarnings([[0, 0], [1, 0.25]], 'loss_curve'), [])
})
