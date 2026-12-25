import assert from 'node:assert/strict'
import test from 'node:test'
import { measuredFlow, measurementDifference } from '../src/measurements.js'

test('250 mL cup times convert seconds to litres per minute', () => {
  assert.equal(measuredFlow('30', 'cup'), 0.5)
  assert.equal(measuredFlow('60', 'cup'), 0.25)
  assert.equal(measuredFlow('0.25', 'lmin'), 0.25)
  assert.equal(measuredFlow('0', 'cup'), null)
  assert.equal(measuredFlow('', 'lmin'), null)
})

test('a stopped outlet keeps absolute differences without dividing by zero', () => {
  assert.deepEqual(measurementDifference(0.25, 0), { absolute: 0.25, percent: null })
  assert.deepEqual(measurementDifference(2, 4), { absolute: -2, percent: -50 })
  assert.equal(measurementDifference(0.25, null), null)
})
