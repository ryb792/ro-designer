import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FIELD_LABELS, MEASUREMENT_GROUPS, MEASUREMENT_USES, importMeasurements, measurementsCsv,
  measurementsJson, mergeMeasurements, normalizeMeasurement } from './calibrationData.js'
import './calibration.css'

const decimalFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const number = value => Number.isFinite(value) ? decimalFormat.format(value) : '—'
const time = value => value && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toLocaleString('zh-CN') : '未记录'

function saveFile(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function DraftFields({ draft, onChange, onSave, onDelete }) {
  const field = (key, value) => onChange({ ...draft, [key]: value })
  return <form className="calibration-editor" onSubmit={event => { event.preventDefault(); onSave() }}>
    <div className="calibration-field-grid">
      <label>工况名称<input value={draft.name ?? ''} onChange={event => field('name', event.target.value)} /></label>
      <label>数据用途<select value={draft.use ?? 'calibration'} onChange={event => field('use', event.target.value)}>
        {Object.entries(MEASUREMENT_USES).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select></label>
    </div>
    <label>数据来源<input value={draft.source ?? ''} onChange={event => field('source', event.target.value)}
      placeholder="实测日期、仪表或记录文件" /></label>
    {MEASUREMENT_GROUPS.map(([name, fields]) => <details className="calibration-group" key={name} open>
      <summary>{name}</summary>
      <div className="calibration-field-grid">
        {fields.map(([key, label, unit, limits = {}]) => <label key={key}>{label} ({unit})
          <input type="number" step="any" min="0" max={limits.max} value={draft[key] ?? ''}
            onChange={event => field(key, event.target.value)} placeholder="未测" />
        </label>)}
      </div>
    </details>)}
    <div className="calibration-actions">
      <button type="submit" className="cad-primary">保存工况</button>
      <button type="button" onClick={onDelete} className="danger">删除工况</button>
    </div>
  </form>
}

function ErrorPlot({ comparisons, metric, value, label, unit }) {
  const points = comparisons.map((row, index) => ({ ...row, index, y: row.metrics?.[metric]?.[value] }))
  const available = points.filter(point => Number.isFinite(point.y))
  if (!available.length) return <p className="calibration-empty">此指标暂无可计算的误差。</p>
  const left = 61, right = 700, top = 18, bottom = 123
  const span = Math.max(...available.map(point => Math.abs(point.y))) || 1
  const low = available.some(point => point.y < 0) ? -span : 0
  const high = span
  const xAt = index => points.length <= 1 ? (left + right) / 2 : left + index * (right - left) / (points.length - 1)
  const yAt = value => bottom - (value - low) * (bottom - top) / (high - low)
  let previous
  const path = points.map(point => {
    if (!Number.isFinite(point.y)) { previous = null; return '' }
    const command = previous ? 'L' : 'M'
    previous = point
    return `${command}${xAt(point.index)},${yAt(point.y)}`
  }).join(' ')
  const intervals = Math.max(1, Math.ceil(points.length / 9))
  return <figure className="calibration-plot">
    <figcaption>{label}（{unit}）</figcaption>
    <svg viewBox="0 0 720 152" role="img" aria-label={`${label}误差曲线`}>
      {[low, (low + high) / 2, high].map(tick => <g key={tick}>
        <line x1={left} x2={right} y1={yAt(tick)} y2={yAt(tick)} stroke="#dce5ed" />
        <text x={left - 7} y={yAt(tick) + 4} textAnchor="end">{number(tick)}</text>
      </g>)}
      <path d={path} fill="none" stroke="#6e9cbf" strokeWidth="1.5" />
      {available.map(point => <circle key={point.index} cx={xAt(point.index)} cy={yAt(point.y)} r="4"
        fill={point.use === 'validation' ? '#077b6c' : '#135fa2'}>
        <title>工况 {point.index + 1} · {MEASUREMENT_USES[point.use]} · {number(point.y)} {unit}</title>
      </circle>)}
      {points.filter(point => point.index % intervals === 0 || point.index === points.length - 1).map(point =>
        <text key={point.index} x={xAt(point.index)} y="143" textAnchor="middle">{point.index + 1}</text>)}
    </svg>
    <div className="calibration-legend"><span>校准</span><span>独立验证</span><small>横轴为工况编号</small></div>
  </figure>
}

function Comparison({ comparisons, records, fitted }) {
  const metrics = [...new Set(comparisons.flatMap(row => Object.keys(row.metrics ?? {})))]
  const [metric, setMetric] = useState('')
  const [value, setValue] = useState('relative_error_pct')
  const selected = metrics.includes(metric) ? metric : metrics[0]
  const definition = FIELD_LABELS.get(selected)
  const recordNames = new Map(records.map(row => [row.id, row.name]))
  if (!selected) return null
  return <section className="calibration-box">
    <h3>{fitted ? '实测与拟合后预测对比' : '实测与预测对比'}</h3>
    <div className="calibration-field-grid">
      <label>指标<select value={selected} onChange={event => setMetric(event.target.value)}>
        {metrics.map(key => <option value={key} key={key}>{FIELD_LABELS.get(key)?.label ?? key}</option>)}
      </select></label>
      <label>曲线显示<select value={value} onChange={event => setValue(event.target.value)}>
        <option value="relative_error_pct">相对误差</option>
        <option value="absolute_error">绝对误差</option>
      </select></label>
    </div>
    <ErrorPlot comparisons={comparisons} metric={selected} value={value} label={definition?.label ?? selected}
      unit={value === 'relative_error_pct' ? '%' : definition?.unit ?? '同实测单位'} />
    <div className="calibration-table-wrap"><table className="calibration-table">
      <thead><tr><th>工况</th><th>数据用途</th><th>实测</th><th>预测</th><th>绝对误差</th><th>相对误差</th></tr></thead>
      <tbody>{comparisons.map((row, index) => {
        const entry = row.metrics?.[selected]
        return <tr key={`${row.id}-${index}`}>
          <td>{index + 1} · {recordNames.get(row.id) || row.id}</td><td>{MEASUREMENT_USES[row.use] || '—'}</td>
          <td>{number(entry?.measured)}</td><td title={entry?.basis ?? undefined}>{number(entry?.predicted)}</td><td>{number(entry?.absolute_error)}</td>
          <td>{Number.isFinite(entry?.relative_error_pct) ? `${number(entry.relative_error_pct)}%` : '—'}</td>
        </tr>
      })}</tbody>
    </table></div>
    <p className="calibration-note">10% 是实际流量、充桶时间和可用水量的实机校准目标。查看结果时应结合各独立验证工况。</p>
  </section>
}

function conditionText(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(conditionText).filter(Boolean).join('、')
  if (value && typeof value === 'object') return Object.entries(value).filter(([, entry]) => entry != null)
    .map(([key, entry]) => `${FIELD_LABELS.get(key)?.label ?? key} ${conditionText(entry)}`).join(' · ')
  return value == null ? '' : String(value)
}

function FitPreview({ report, graph, lib, onApply, disabled }) {
  const definitions = new Map((lib?.components ?? []).map(definition => [definition.id, definition]))
  const components = new Map((graph?.nodes ?? []).map(node => [node.id, node]))
  return <section className="calibration-box">
    <h3>拟合参数</h3>
    <p className="calibration-note">版本 {report.version || '未记录'} · 适用工况 {conditionText(report.applicable_conditions) || '见本次实测记录'}</p>
    <div className="calibration-table-wrap"><table className="calibration-table">
      <thead><tr><th>元件</th><th>参数</th><th>当前值</th><th>拟合值</th></tr></thead>
      <tbody>{report.patches.flatMap(patch => {
        const node = components.get(patch.component_id)
        const definition = definitions.get(node?.component_id ?? node?.type)
        return Object.entries(patch.params).map(([key, value]) => {
          const param = definition?.params?.find(entry => entry.key === key)
          const previous = node?.params?.[key] ?? param?.default
          return <tr key={`${patch.component_id}-${key}`}>
            <td>{definition?.name ?? patch.component_id} · {patch.component_id}</td>
            <td>{param?.label ?? FIELD_LABELS.get(key)?.label ?? key}</td>
            <td>{number(previous)}</td><td>{number(value)} {param?.unit}</td>
          </tr>
        })
      })}</tbody>
    </table></div>
    <button type="button" className="cad-primary" onClick={onApply} disabled={disabled}>应用校准</button>
  </section>
}

export default function CalibrationCenter({ data, activeValid = true, onChange, onEvaluate, onApply, onUndo, graph, lib }) {
  const state = data ?? { measurements: [], active: null, history: [] }
  const records = state.measurements ?? []
  const stateRef = useRef(state)
  stateRef.current = state
  const file = useRef(null)
  const [id, setId] = useState('')
  const [draft, setDraft] = useState(null)
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const basis = useMemo(() => JSON.stringify([records, graph]), [records, graph])
  const basisRef = useRef(basis)
  basisRef.current = basis
  const selected = records.find(row => row.id === id) ?? records[0]
  const editing = draft?.id === selected?.id ? draft : selected
  const dirty = Boolean(draft && selected && draft.id === selected.id && JSON.stringify(draft) !== JSON.stringify(selected))
  const currentReport = report?.basis === basis ? report.result : null
  const history = Array.isArray(state.history) ? state.history : []

  useEffect(() => { if (draft && !records.some(row => row.id === draft.id)) setDraft(null) }, [records, draft])

  function select(next) {
    if (dirty && !window.confirm('当前工况有未保存的修改，是否切换？')) return
    setId(next)
    setDraft(null)
    setError('')
    setNotice('')
  }

  function changeRows(rows) {
    onChange({ ...stateRef.current, measurements: rows })
  }

  function add() {
    if (dirty && !window.confirm('当前工况有未保存的修改，是否新增？')) return
    const row = normalizeMeasurement({}, records.length + 1)
    changeRows([...records, row])
    setId(row.id)
    setDraft(null)
    setError('')
    setNotice('')
  }

  function save() {
    try {
      const row = normalizeMeasurement(editing, records.findIndex(item => item.id === selected.id) + 1)
      changeRows(records.map(item => item.id === row.id ? row : item))
      setDraft(null)
      setError('')
      setNotice('工况已录入当前方案。')
    } catch (reason) { setError(reason.message) }
  }

  function remove() {
    if (!window.confirm(`删除工况「${selected.name}」？`)) return
    changeRows(records.filter(row => row.id !== selected.id))
    setId('')
    setDraft(null)
    setNotice('工况已删除。')
  }

  async function load(event) {
    const origin = stateRef.current
    const selectedFile = event.target.files?.[0]
    event.target.value = ''
    if (!selectedFile) return
    setError('')
    try {
      const imported = importMeasurements(await selectedFile.text(), selectedFile.name)
      if (origin !== stateRef.current) throw new Error('导入时方案数据已变更，请重新选择文件。')
      const next = mergeMeasurements(records, imported)
      changeRows(next)
      setId(next[records.length].id)
      setDraft(null)
      setNotice(`已导入 ${imported.length} 条工况。`)
    } catch (reason) { setError(reason.message) }
  }

  async function evaluate(action) {
    const current = basis
    setBusy(true)
    setError('')
    setReport(null)
    setNotice('')
    try {
      const result = await onEvaluate({ action, measurements: records })
      if (basisRef.current === current && result) setReport({ basis: current, result, action })
    } catch (reason) {
      if (basisRef.current === current) setError(reason.message)
    } finally { setBusy(false) }
  }

  async function updateActive(operation, value, message) {
    setError('')
    try {
      const applied = await operation(value)
      if (applied === false) return
      setNotice(message)
      setReport(null)
    } catch (reason) { setError(reason.message) }
  }

  const valid = Boolean(state.active && activeValid)
  return <section className="calibration-center" aria-label="实测与仿真对比">
    <header className="calibration-heading">
      <p>按同一套设备记录多组工况，并指定用于拟合或独立验证。工况随方案保存。</p>
      <span className={`calibration-status${valid ? ' active' : ''}`}>
        {valid ? `已应用 ${state.active.version ?? '校准'}` : state.active ? '待复核 · 未校准' : '未校准'}
      </span>
    </header>

    {error && <p className="calibration-warning" role="alert">{error}</p>}
    {notice && <p className="calibration-note" role="status">{notice}</p>}

    <div className="calibration-grid">
      <section className="calibration-box">
        <h3>实测工况</h3>
        <div className="calibration-actions">
          <button type="button" onClick={add} className="cad-primary">添加工况</button>
          <button type="button" onClick={() => {
            if (!dirty || window.confirm('当前工况有未保存的修改，是否导入？')) file.current?.click()
          }}>导入实测数据</button>
          <button type="button" onClick={() => saveFile('实测工况.csv', measurementsCsv(records), 'text/csv;charset=utf-8')}>
            {records.length ? '导出 CSV' : '下载 CSV 模板'}
          </button>
          <button type="button" onClick={() => saveFile('实测工况.json', measurementsJson(records), 'application/json;charset=utf-8')}
            disabled={!records.length}>导出 JSON</button>
          <input type="file" ref={file} accept=".csv,.json,text/csv,application/json" hidden onChange={load} />
        </div>
        {records.length ? <>
          <label className="calibration-select">选择工况<select value={selected.id} onChange={event => select(event.target.value)}>
            {records.map(row => <option value={row.id} key={row.id}>{row.name} · {MEASUREMENT_USES[row.use]}</option>)}
          </select></label>
          <DraftFields draft={editing} onChange={setDraft} onSave={save} onDelete={remove} />
        </> : <p className="calibration-empty">暂无实测工况。录入实测值或导入文件后可开展对比和拟合。</p>}
      </section>

      <div className="calibration-analysis">
        <section className="calibration-box">
          <h3>校准与验证</h3>
          <p className="calibration-note">校准 {records.filter(row => row.use === 'calibration').length} 组 · 独立验证 {records.filter(row => row.use === 'validation').length} 组</p>
          <div className="calibration-actions">
            <button type="button" onClick={() => evaluate('compare')} disabled={busy || !records.length || dirty}>对比实测与仿真</button>
            <button type="button" onClick={() => evaluate('fit')} disabled={busy || !records.length || dirty}>拟合参数</button>
          </div>
          {dirty && <p className="calibration-note">保存当前工况后可计算。</p>}
          {busy && <p role="status" className="calibration-note">正在计算…</p>}
          {(currentReport?.diagnostics ?? []).map((message, index) => <p className="calibration-warning" key={index}>
            {typeof message === 'string' ? message : message.message}
          </p>)}
        </section>
        {currentReport?.comparisons?.length > 0 && <Comparison comparisons={currentReport.comparisons} records={records}
          fitted={report.action === 'fit' && currentReport.patches?.length > 0} />}
        {currentReport?.ok && currentReport.patches?.length > 0 && <FitPreview report={currentReport} graph={graph} lib={lib}
          disabled={busy || dirty} onApply={() => updateActive(onApply, currentReport, '已应用校准参数并记录版本。')} />}
        {(state.active || history.length > 0) && <section className="calibration-box">
          <h3>校准记录</h3>
          {state.active && <>
            <p className="calibration-note">{state.active.version ?? '当前校准'} · {time(state.active.applied_at ?? state.active.appliedAt)}</p>
            {!activeValid && <p className="calibration-warning">关联的元件或参数已变更。请用当前方案重新对比。</p>}
            {state.active.applicable_conditions && <p className="calibration-note">适用工况 {conditionText(state.active.applicable_conditions)}</p>}
            {state.active.sources?.length > 0 && <p className="calibration-note">数据来源 {conditionText(state.active.sources)}</p>}
            <button type="button" disabled={!activeValid} onClick={() => updateActive(onUndo, undefined, '已恢复应用前的参数。')}>恢复原参数</button>
          </>}
          {history.length > 0 && <ol className="calibration-history">{history.map((entry, index) => <li key={entry.id ?? index}>
            <strong>{entry.version ?? entry.action ?? '校准记录'}</strong> · {time(entry.applied_at ?? entry.appliedAt ?? entry.at)}
            {entry.applicable_conditions && <span>{conditionText(entry.applicable_conditions)}</span>}
          </li>)}</ol>}
        </section>}
      </div>
    </div>
  </section>
}
