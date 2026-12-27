import { recordsCsv } from './cutList.js'

export const MEASUREMENT_GROUPS = [
  ['进水与工况', [
    ['feed_pressure_bar', '进水表压', 'bar'], ['temperature_c', '水温', '°C', { max: 100 }],
    ['feed_tds_ppm', '进水 TDS', 'ppm'], ['tank_pressure_bar', '起始桶表压', 'bar'],
    ['faucet_open_pct', '龙头开度', '%', { max: 100 }],
  ]],
  ['出水实测', [
    ['permeate_lmin', '纯水流量', 'L/min'], ['waste_lmin', '废水流量', 'L/min'],
    ['permeate_tds_ppm', '纯水 TDS', 'ppm'], ['fill_time_s', '充桶时间', 's'],
    ['draw_time_s', '放水时间', 's'], ['usable_l', '可用水量', 'L'],
  ]],
  ['压力桶与开关', [
    ['tank_capacity_l', '压力桶有效总容积', 'L', { positive: true }],
    ['tank_precharge_bar', '压力桶预充表压', 'bar'], ['tank_rated_bar', '压力桶额定表压', 'bar', { positive: true }],
    ['high_cutout_bar', '高压开关断开压力', 'bar'], ['high_restart_bar', '高压开关恢复压力', 'bar'],
    ['low_cutout_bar', '低压开关断开压力', 'bar'], ['low_restart_bar', '低压开关恢复压力', 'bar'],
  ]],
]

export const MEASUREMENT_FIELDS = MEASUREMENT_GROUPS.flatMap(([, fields]) => fields)
export const FIELD_LABELS = new Map(MEASUREMENT_FIELDS.map(([key, label, unit]) => [key, { label, unit }]))
export const MEASUREMENT_USES = { calibration: '校准', validation: '独立验证' }
const metadata = ['id', 'name', 'use', 'source']
const columns = [...metadata, ...MEASUREMENT_FIELDS.map(([key]) => key)]

export function normalizeMeasurement(row, position = 1) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`第 ${position} 条工况必须是对象。`)
  const use = String(row.use ?? 'calibration').trim() || 'calibration'
  if (!Object.hasOwn(MEASUREMENT_USES, use)) throw new Error(`第 ${position} 条工况的用途无效。`)
  const result = {
    id: String(row.id || '').trim() || globalThis.crypto.randomUUID(),
    name: String(row.name || '').trim() || `工况 ${position}`,
    use, source: String(row.source ?? '').trim(),
  }
  for (const [key, label, unit, limit = {}] of MEASUREMENT_FIELDS) {
    const raw = row[key]
    if (raw == null || (typeof raw === 'string' && !raw.trim())) continue
    const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN
    if (!Number.isFinite(value) || value < 0 || (limit.positive && value === 0) || value > (limit.max ?? Infinity)) {
      throw new Error(`第 ${position} 条工况的${label}无效（${unit}）。`)
    }
    result[key] = value
  }
  return result
}

function csvRows(text) {
  const rows = []
  let row = [], cell = '', quoted = false, closed = false
  function addCell() {
    row.push(cell)
    cell = ''
    closed = false
  }
  function addRow() {
    addCell()
    if (row.some(value => value.trim())) rows.push(row)
    row = []
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char !== '"') cell += char
      else if (text[index + 1] === '"') {
        cell += '"'
        index++
      } else {
        quoted = false
        closed = true
      }
      continue
    }
    if (char === ',') addCell()
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index++
      addRow()
    } else if (char === '"' && !cell && !closed) quoted = true
    else if (char === '"' || closed) throw new Error('CSV 引号格式无效，请使用逗号分隔的 UTF-8 文件。')
    else cell += char
  }
  if (quoted) throw new Error('CSV 中存在未关闭的引号。')
  addRow()
  return rows
}

function fromCsv(text) {
  const [header, ...rows] = csvRows(text)
  const fields = header?.map(cell => cell.trim()) ?? []
  if (!fields.some(key => FIELD_LABELS.has(key)) || new Set(fields).size !== fields.length) {
    throw new Error('CSV 缺少可识别的实测列，或列名重复。请从软件导出模板。')
  }
  return rows.map((row, index) => {
    if (row.length > fields.length) throw new Error(`CSV 第 ${index + 2} 行的列数超过表头。`)
    return Object.fromEntries(fields.map((key, i) => [key, row[i] ?? '']))
  })
}

export function importMeasurements(content, filename) {
  const text = content.replace(/^\uFEFF/, '')
  let rows
  if (/\.json$/i.test(filename)) {
    const record = JSON.parse(text)
    if (!Array.isArray(record) && record?.schema && (record.schema !== 'ro-designer-measurements' || record.version !== 1)) {
      throw new Error('实测 JSON 文件的格式或版本不受支持。')
    }
    rows = Array.isArray(record) ? record : record?.measurements
  } else rows = fromCsv(text)
  if (!Array.isArray(rows) || !rows.length) throw new Error('文件中没有可导入的工况。')
  return rows.map((row, index) => normalizeMeasurement(row, index + 1))
}

export function mergeMeasurements(existing, imported) {
  const used = new Set(existing.map(row => row.id))
  const additions = imported.map(row => {
    let id = row.id
    while (used.has(id)) id = globalThis.crypto.randomUUID()
    used.add(id)
    return id === row.id ? row : { ...row, id }
  })
  return [...existing, ...additions]
}

export function measurementsCsv(rows) {
  return recordsCsv([columns, ...rows.map(row => columns.map(key => row[key]))])
}

export function measurementsJson(rows) {
  return `${JSON.stringify({ schema: 'ro-designer-measurements', version: 1, measurements: rows }, null, 2)}\n`
}
