export const MODEL_SOURCES = {
  manufacturer: '厂家资料',
  measured: '实测',
  estimate: '估计值',
}

export const COMPONENT_MODEL_FILE = 'ro-designer-component-models'

const object = value => value && typeof value === 'object' && !Array.isArray(value)
const plainText = value => typeof value === 'string' ? value.trim() : ''

export function newModelId() {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `user-${suffix}`
}

export function blankModel(componentType) {
  return {
    id: newModelId(), component_type: componentType, manufacturer: '', model: '',
    source: '', version: '1.0', source_kind: 'estimate', units: {}, ranges: {}, params: {}, notes: '',
  }
}

export function copyModel(model) {
  const { builtin, ...content } = model
  return { ...structuredClone(content), id: newModelId(), model: `${model.model}（副本）` }
}

export function normalizeModel(record) {
  if (!object(record)) throw new Error('型号条目须为 JSON 对象。')
  const model = Object.fromEntries(['id', 'component_type', 'manufacturer', 'model', 'source', 'version', 'source_kind']
    .map(key => [key, plainText(record[key])]))
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(model.id)) throw new Error('型号编号应为 1–96 个字母、数字、点、下划线或连字符。')
  if (!model.component_type || !model.model || !model.source || !model.version || !Object.hasOwn(MODEL_SOURCES, model.source_kind)) {
    throw new Error('请提供元件类型、型号、来源、版本及有效的来源类别。')
  }
  if (model.source_kind === 'manufacturer' && (!model.manufacturer || !sourceLink(model.source))) {
    throw new Error('厂家资料需要厂家名称和可核查的 HTTP 或 HTTPS 地址。')
  }
  if (!object(record.params) || !Object.keys(record.params).length) throw new Error('请至少填写一项型号参数。')
  model.params = structuredClone(record.params)
  if (record.units != null && (!object(record.units) || Object.values(record.units).some(unit => typeof unit !== 'string' || !unit.trim()))) {
    throw new Error('参数单位须填写为非空文本。')
  }
  model.units = structuredClone(record.units ?? {})
  if (record.ranges != null && !object(record.ranges)) throw new Error('适用范围须为 JSON 对象。')
  model.ranges = Object.fromEntries(Object.entries(record.ranges ?? {}).map(([key, bounds]) => {
    if (!Array.isArray(bounds) || bounds.length !== 2 || bounds.every(value => value === null)
      || bounds.some(value => value !== null && !Number.isFinite(value))
      || (bounds[0] !== null && bounds[1] !== null && bounds[0] > bounds[1])) {
      throw new Error(`适用范围 ${key} 的上下限无效。`)
    }
    return [key, [...bounds]]
  }))
  if (plainText(record.notes)) model.notes = plainText(record.notes)
  return model
}

export function sourceLink(source) {
  try {
    const url = new URL(source)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

export function modelsJson(models) {
  return JSON.stringify({ schema: COMPONENT_MODEL_FILE, version: 1, models: models.map(normalizeModel) }, null, 2)
}

export function importModels(text, existing, makeId = newModelId) {
  let file
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法读取该型号 JSON 文件。')
  }
  if (file?.schema && (file.schema !== COMPONENT_MODEL_FILE || file.version !== 1)) {
    throw new Error('该文件的型号库格式或版本不受支持。')
  }
  const records = Array.isArray(file) ? file : file?.models
  if (!Array.isArray(records) || !records.length) throw new Error('文件中没有可导入的元件型号。')
  const ids = new Set(existing.map(model => model.id))
  return records.map((record, index) => {
    try {
      const model = normalizeModel(record)
      while (ids.has(model.id)) model.id = makeId()
      ids.add(model.id)
      return model
    } catch (error) {
      throw new Error(`第 ${index + 1} 个型号 · ${error.message}`)
    }
  })
}

export function curveWarnings(points, kind) {
  if (!points.length) return []
  if (points.length < 2 || points.length > 100) return ['曲线需要 2 至 100 个测点。']
  if (points.some(point => !Array.isArray(point) || point.length !== 2
    || point.some(value => !['number', 'string'].includes(typeof value) || !String(value).trim()
      || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1e9))) {
    return ['每个曲线点都需要非负的流量和压差。']
  }
  const warnings = []
  if (points.some((point, index) => index > 0 && Number(point[0]) <= Number(points[index - 1][0]))) {
    warnings.push('请按流量从小到大录入，流量值不能重复。')
  }
  const sign = kind === 'pump_curve' ? -1 : 1
  if (points.some((point, index) => index > 0 && sign * Number(point[1]) < sign * Number(points[index - 1][1]))) {
    warnings.push(kind === 'pump_curve' ? '水泵增压应随流量增加而不升高。' : '阻力压降应随流量增加而不降低。')
  }
  if (kind === 'loss_curve' && Number(points[0][0]) === 0 && Number(points[0][1]) !== 0) {
    warnings.push('阻力曲线的零流量测点应有零压降。')
  }
  return warnings
}
