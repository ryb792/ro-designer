export function measuredFlow(value, mode) {
  if (value == null || String(value).trim() === '') return null
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount < 0) return null
  if (mode === 'cup') return amount > 0 ? 15 / amount : null
  return amount
}

export function measurementDifference(estimate, measured) {
  if (!Number.isFinite(estimate) || !Number.isFinite(measured) || measured < 0) return null
  const absolute = estimate - measured
  return { absolute, percent: measured > 0 ? absolute / measured * 100 : null }
}
