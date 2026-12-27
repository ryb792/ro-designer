export const EMPTY_CALIBRATION = Object.freeze({ measurements: [], active: null, history: [] })

export function restoreCalibration(value) {
  if (!value || !Array.isArray(value.measurements)) return EMPTY_CALIBRATION
  const history = Array.isArray(value.history) ? value.history : []
  const active = value.active && history.some(entry => entry?.id === value.active.id) ? value.active : null
  return { measurements: value.measurements, active, history }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const safeKey = key => /^[a-z][a-z0-9_]*$/i.test(key) && key !== 'constructor' && key !== 'prototype'

export function calibrationMatches(nodes, active) {
  return Boolean(Array.isArray(active?.changes) && active.changes.length && active.changes.every(change => {
    const params = nodes.find(node => node.id === change?.id)?.data.params
    return params && change.after && Object.entries(change.after).every(([key, value]) => same(params[key], value))
  }))
}

export function applyCalibration(project, report, id, date, mode) {
  if (!report.ok || !Array.isArray(report.patches) || !report.patches.length) throw new Error('当前没有可应用的拟合参数')
  const data = project.calibration || EMPTY_CALIBRATION
  const patches = new Map()
  for (const patch of report.patches) {
    const entries = Object.entries(patch.params || {})
    if (!project.nodes.some(node => node.id === patch.component_id) || patches.has(patch.component_id)
        || !entries.length || entries.some(([key, value]) => !safeKey(key) || !Number.isFinite(value))) {
      throw new Error('拟合参数与当前方案中的元件不匹配')
    }
    patches.set(patch.component_id, patch.params)
  }
  const changes = []
  const nodes = project.nodes.map(node => {
    const after = patches.get(node.id)
    if (!after) return node
    const params = node.data.params
    const keys = Object.keys(after)
    const before = Object.fromEntries(keys.filter(key => Object.hasOwn(params, key)).map(key => [key, params[key]]))
    changes.push({ id: node.id, before, after })
    return { ...node, data: { ...node.data, params: { ...params, ...after } } }
  })
  const active = { id, created_at: date, applied_at: date, version: report.version, mode,
    previous_id: data.active?.id || null, changes, applicable_conditions: report.applicable_conditions || null,
    sources: report.sources || [], training_ids: report.training_ids || [], validation_ids: report.validation_ids || [],
    comparisons: report.comparisons || [], diagnostics: report.diagnostics || [],
    measurements: structuredClone(data.measurements) }
  return { ...project, nodes, calibration: { ...data, active, history: [...data.history, active] } }
}

export function undoCalibration(project) {
  const data = project.calibration || EMPTY_CALIBRATION
  const active = data.active
  if (!calibrationMatches(project.nodes, active)) throw new Error('相关元件或参数已改动。请先核对当前参数，再撤销校准。')
  const byId = new Map(active.changes.map(change => [change.id, change]))
  const nodes = project.nodes.map(node => {
    const change = byId.get(node.id)
    if (!change) return node
    const params = { ...node.data.params }
    for (const key of Object.keys(change.after).filter(safeKey)) {
      if (Object.hasOwn(change.before, key)) params[key] = change.before[key]
      else delete params[key]
    }
    return { ...node, data: { ...node.data, params } }
  })
  const previous = data.history.find(entry => entry.id === active.previous_id) || null
  return { ...project, nodes, calibration: { ...data, active: previous } }
}
