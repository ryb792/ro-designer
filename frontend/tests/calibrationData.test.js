import assert from 'node:assert/strict'
import test from 'node:test'
import { importMeasurements, measurementsCsv, measurementsJson, mergeMeasurements, normalizeMeasurement } from '../src/calibrationData.js'

const measured = {
  id: 'run-A', name: '低温,有桶', use: 'validation', source: '量杯 "A"\n现场记录',
  feed_pressure_bar: 2.5, temperature_c: 17, permeate_lmin: 0.35, waste_lmin: 0, usable_l: 2.3,
}

test('measurement CSV and JSON preserve zero values, unknown fields, units and independent datasets', () => {
  for (const [exporter, extension] of [[measurementsCsv, 'csv'], [measurementsJson, 'json']]) {
    const [actual] = importMeasurements(exporter([measured]), `记录.${extension}`)
    assert.deepEqual(actual, measured)
    assert.equal(actual.permeate_tds_ppm, undefined)
  }
  assert.match(measurementsCsv([{ ...measured, source: '=1+1' }]), /"'=1\+1"/)
})

test('imports do not replace an existing record with the same ID', () => {
  const merged = mergeMeasurements([measured], [measured, { ...measured, id: 'run-B' }])
  assert.equal(merged.length, 3)
  assert.equal(merged[0], measured)
  assert.notEqual(merged[1].id, measured.id)
  assert.equal(merged[2].id, 'run-B')
})

test('invalid measurement rows and malformed CSV are diagnosed instead of converted into zero', () => {
  assert.throws(() => normalizeMeasurement({ ...measured, permeate_lmin: false }), /纯水流量/)
  assert.throws(() => normalizeMeasurement({ ...measured, tank_capacity_l: 0 }), /有效总容积/)
  assert.throws(() => normalizeMeasurement({ ...measured, faucet_open_pct: 101 }), /龙头开度/)
  assert.throws(() => normalizeMeasurement({ ...measured, use: 'sample' }), /用途/)
  assert.throws(() => importMeasurements('id,permeate_lmin\n"unfinished', 'record.csv'), /引号/)
  assert.throws(() => importMeasurements('id,permeate_lmin,permeate_lmin\nx,1,2', 'record.csv'), /重复/)
  assert.throws(() => importMeasurements('{"schema":"future","version":7,"measurements":[]}', 'record.json'), /版本/)
})
