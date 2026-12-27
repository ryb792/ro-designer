import assert from 'node:assert/strict'
import test from 'node:test'
import { applyCalibration, calibrationMatches, restoreCalibration, undoCalibration } from '../src/calibrationProject.js'

const source = () => ({ nodes: [{ id: 'pump', data: { params: { h0: 8 } } }],
  calibration: { active: null, history: [], measurements: [{ id: 'r1', name: '验收样例' }] } })
const report = params => ({ ok: true, version: 'test', patches: [{ component_id: 'pump', params }],
  training_ids: ['r1'], validation_ids: ['v1'] })

test('a calibration transaction can be saved, restored, and rolled back without losing observations', () => {
  const initial = source()
  const applied = applyCalibration(initial, report({ h0: 9, q_work: 0.2 }), 'fit-1', 'date', 'schematic')
  const reopened = JSON.parse(JSON.stringify(applied))
  reopened.calibration = restoreCalibration(reopened.calibration)
  assert(calibrationMatches(reopened.nodes, reopened.calibration.active))
  const undone = undoCalibration(reopened)
  assert.deepEqual(undone.nodes, initial.nodes)
  assert.equal(undone.calibration.active, null)
  assert.deepEqual(undone.calibration.measurements, initial.calibration.measurements)
  assert.deepEqual(undone.calibration.history[0].validation_ids, ['v1'])
  assert.equal(initial.nodes[0].data.params.h0, 8)
})

test('consecutive calibrations can be undone in sequence and a stale rollback preserves manual edits', () => {
  const a = applyCalibration(source(), report({ h0: 9 }), 'a', 'date', 'schematic')
  const b = applyCalibration(a, report({ h0: 10 }), 'b', 'date', 'assembly')
  assert.equal(undoCalibration(b).calibration.active.id, 'a')
  assert.deepEqual(undoCalibration(undoCalibration(b)).nodes, source().nodes)
  b.nodes[0].data.params.h0 = 7
  assert(!calibrationMatches(b.nodes, b.calibration.active))
  assert.throws(() => undoCalibration(b), /参数已改动/)
})
