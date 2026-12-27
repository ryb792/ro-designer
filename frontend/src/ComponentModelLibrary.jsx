import React, { useMemo, useRef, useState } from 'react'
import { MODEL_SOURCES, blankModel, copyModel, curveWarnings, importModels, modelsJson,
  normalizeModel, sourceLink } from './componentModelData.js'
import './componentModelLibrary.css'

const RESISTANCE_MODELS = new Set(['kq2', 'orifice', 'check', 'pipe', 'merge', 'regulator'])
const EXTRA_FIELDS = {
  ro_mem: [
    { key: 'test_temperature_c', label: '标定测试水温', unit: '°C', min: 0, max: 100 },
    { key: 'test_recovery_pct', label: '标定测试回收率', unit: '%', min: 0, max: 99.9999 },
    { key: 'temperature_model', label: '温度修正', default: '', options: [{ value: 'filmtec', label: 'FilmTec 温度修正公式' }] },
  ],
  pipe: [
    { key: 'loss_reference_length_m', label: '阻力曲线标定管长', unit: 'm', min: 0.001 },
    { key: 'roughness_mm', label: '管内壁绝对粗糙度', unit: 'mm', min: 0 },
    { key: 'minor_loss_k', label: '局部阻力系数 K', min: 0 },
  ],
}
const CURVE_SPECS = {
  pump_curve: { label: '水泵压力–流量曲线', pressure: '增压', unit: 'L/min, bar' },
  loss_curve: { label: '流量–阻力曲线', pressure: '压降', unit: 'L/min, bar' },
}
const RANGE_FIELDS = {
  flow_lmin: { label: '工作流量', unit: 'L/min' },
  feed_flow_lmin: { label: '进水流量', unit: 'L/min' },
  pressure_bar: { label: '工作压力', unit: 'bar' },
  feed_pressure_bar: { label: '进水压力', unit: 'bar' },
  inlet_pressure_bar: { label: '入口压力', unit: 'bar' },
  tank_pressure_bar: { label: '压力桶表压', unit: 'bar' },
  head_bar: { label: '水泵增压', unit: 'bar' },
  pressure_drop_bar: { label: '压降', unit: 'bar' },
  temperature_c: { label: '进水温度', unit: '°C' },
  feed_tds_ppm: { label: '进水 TDS', unit: 'ppm' },
}

const parameterFields = definition => [...(definition?.params ?? []), ...(EXTRA_FIELDS[definition?.id] ?? [])]
const curveKeys = definition => {
  if (definition?.id === 'pump') return ['pump_curve']
  return RESISTANCE_MODELS.has(definition?.model) ? ['loss_curve'] : []
}
const selectableDefinition = definition => parameterFields(definition).length || curveKeys(definition).length
const rangeText = ([minimum, maximum]) => minimum === null ? `≤ ${maximum}` : maximum === null ? `≥ ${minimum}` : `${minimum} 至 ${maximum}`

function prepareDraft(profile) {
  const { params, units, ranges, ...identity } = profile
  return {
    ...identity,
    params: structuredClone(params),
    unitRows: Object.entries(units ?? {}),
    rangeRows: Object.entries(ranges ?? {}).map(([key, bounds]) => [key, ...bounds.map(value => value ?? '')]),
  }
}

function recordsFromRows(rows, mapValue) {
  const keys = new Set()
  return Object.fromEntries(rows.map(([untrimmed, ...values]) => {
    const key = untrimmed.trim()
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || keys.has(key)) throw new Error('请使用唯一的英文参数键，以下划线分隔单词。')
    keys.add(key)
    return [key, mapValue(...values)]
  }))
}

function draftProfile(draft, definition) {
  const { unitRows, rangeRows, ...profile } = draft
  const fields = new Map(parameterFields(definition).map(field => [field.key, field]))
  const units = recordsFromRows(unitRows, value => value.trim())
  const params = Object.fromEntries(Object.entries(draft.params).flatMap(([key, value]) => {
    if (Object.hasOwn(CURVE_SPECS, key)) {
      const warnings = curveWarnings(value, key)
      if (warnings.length) throw new Error(`${CURVE_SPECS[key].label} · ${warnings.join(' ')}`)
      if (!value.length) return []
      units[key] ||= CURVE_SPECS[key].unit
      return [[key, value.map(pair => pair.map(Number))]]
    }
    if (value === '' || value == null) return []
    const field = fields.get(key)
    if (field?.unit) units[key] ||= field.unit
    const parsed = typeof field?.default !== 'string' && typeof value === 'string' ? Number(value) : value
    return [[key, parsed]]
  }))
  const ranges = recordsFromRows(rangeRows, (...bounds) => bounds.map(value => value === '' ? null : Number(value)))
  for (const key of Object.keys(ranges)) {
    if (RANGE_FIELDS[key]?.unit) units[key] ||= RANGE_FIELDS[key].unit
  }
  return normalizeModel({ ...profile, params, units, ranges })
}

function ParamField({ field, value, onChange }) {
  const { key, label, unit, min, max, default: defaultValue, options } = field
  return <label title={field.desc || key}>{label}{unit ? `（${unit}）` : ''}
    {typeof defaultValue === 'boolean' ? <select value={value === '' || value == null ? '' : String(value)}
      onChange={event => onChange(event.target.value === '' ? '' : event.target.value === 'true')}>
      <option value="">未填写</option><option value="true">开</option><option value="false">关</option>
    </select> : typeof defaultValue === 'string' && options ? <select value={value ?? ''} onChange={event => onChange(event.target.value)}>
      <option value="">未填写</option>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select> : <input type={typeof defaultValue === 'string' ? 'text' : 'number'} value={value ?? ''} placeholder="未填写"
      min={min} max={max} step="any" onChange={event => onChange(event.target.value)} />}
  </label>
}

function CurveEditor({ kind, points, onChange }) {
  const { label, pressure } = CURVE_SPECS[kind]
  const warnings = curveWarnings(points, kind)
  const edit = (row, column, value) => onChange(points.map((pair, index) => index !== row ? pair :
    pair.map((bound, position) => position === column ? value : bound)))
  return <fieldset className="model-curve"><legend>{label}</legend>
    {points.length > 0 && <div className="model-table-scroll"><table>
      <thead><tr><th>流量（L/min）</th><th>{pressure}（bar）</th><th aria-label="操作" /></tr></thead>
      <tbody>{points.map((point, index) => <tr key={index}>
        <td><input aria-label={`测点 ${index + 1} 流量`} type="number" min="0" step="any" required
          value={point[0]} onChange={event => edit(index, 0, event.target.value)} /></td>
        <td><input aria-label={`测点 ${index + 1} ${pressure}`} type="number" min="0" step="any" required
          value={point[1]} onChange={event => edit(index, 1, event.target.value)} /></td>
        <td><button type="button" aria-label={`删除测点 ${index + 1}`} onClick={() => onChange(points.filter((_, row) => row !== index))}>删除</button></td>
      </tr>)}</tbody>
    </table></div>}
    <button type="button" disabled={points.length >= 100} onClick={() => onChange([...points, ['', '']])}>添加曲线点</button>
    {warnings.length > 0 && <p className="model-warning">{warnings.join(' ')}</p>}
  </fieldset>
}

function MetadataRows({ kind, rows, onChange, fields }) {
  const range = kind === 'range'
  const edit = (rowNumber, column, value) => onChange(rows.map((row, index) => index !== rowNumber ? row :
    row.map((item, position) => position === column ? value : item)))
  const listId = range ? 'model-range-keys' : 'model-unit-keys'
  return <div className="model-metadata-rows">
    <datalist id={listId}>{fields.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</datalist>
    {rows.length > 0 && <div className="model-table-scroll"><table><thead><tr>
      <th>{range ? '工况参数键' : '参数键'}</th><th>{range ? '最小值' : '单位'}</th>{range && <th>最大值</th>}<th aria-label="操作" />
    </tr></thead><tbody>{rows.map((row, index) => <tr key={index}>
      <td><input aria-label={`第 ${index + 1} 项参数键`} list={listId} value={row[0]} required
        onChange={event => edit(index, 0, event.target.value)} /></td>
      <td><input aria-label={range ? `第 ${index + 1} 项最小值` : `第 ${index + 1} 项单位`} type={range ? 'number' : 'text'}
        value={row[1]} step="any" required={!range} onChange={event => edit(index, 1, event.target.value)} /></td>
      {range && <td><input aria-label={`第 ${index + 1} 项最大值`} type="number" step="any" value={row[2]}
        onChange={event => edit(index, 2, event.target.value)} /></td>}
      <td><button type="button" aria-label={`删除第 ${index + 1} 项${range ? '范围' : '单位'}`}
        onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}>删除</button></td>
    </tr>)}</tbody></table></div>}
    <button type="button" onClick={() => onChange([...rows, range ? ['', '', ''] : ['', '']])}>
      {range ? '添加有效范围' : '添加单位'}
    </button>
  </div>
}

function Editor({ draft, definition, definitions, busy, onChange, onSubmit, onCancel }) {
  const change = (key, value) => onChange({ ...draft, [key]: value })
  const param = (key, value) => change('params', { ...draft.params, [key]: value })
  const fields = parameterFields(definition)
  const curves = curveKeys(definition)
  const unitFields = [...fields.map(field => [field.key, field.label]), ...curves.map(key => [key, CURVE_SPECS[key].label]),
    ...Object.entries(RANGE_FIELDS).map(([key, field]) => [key, field.label])]
  return <form className="model-editor" onSubmit={event => { event.preventDefault(); onSubmit() }}>
    <fieldset disabled={busy} className="model-editor-fields">
      <div className="model-fields">
        <label>元件类型<select value={draft.component_type} onChange={event => onChange({ ...draft,
          component_type: event.target.value, params: {}, unitRows: [], rangeRows: [] })}>
          {definitions.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label>
        <label>型号<input value={draft.model} required maxLength="240" onChange={event => change('model', event.target.value)} /></label>
        <label>厂家<input value={draft.manufacturer} required={draft.source_kind === 'manufacturer'} maxLength="240"
          onChange={event => change('manufacturer', event.target.value)} /></label>
        <label>数据版本<input value={draft.version} required maxLength="100" onChange={event => change('version', event.target.value)} /></label>
        <label>来源类别<select value={draft.source_kind} onChange={event => change('source_kind', event.target.value)}>
          {Object.entries(MODEL_SOURCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>参数来源<input value={draft.source} required maxLength="2000" onChange={event => change('source', event.target.value)}
          placeholder={draft.source_kind === 'manufacturer' ? '规格书或性能曲线的网页地址' : '实测记录、估计依据或文件名'} /></label>
      </div>
      {curves.map(key => <CurveEditor key={key} kind={key} points={draft.params[key] ?? []} onChange={value => param(key, value)} />)}
      {fields.length > 0 && <details className="model-group" open={curves.length === 0}>
        <summary>型号参数</summary>
        <div className="model-fields">{fields.map(field => <ParamField key={field.key} field={field}
          value={draft.params[field.key]} onChange={value => param(field.key, value)} />)}</div>
      </details>}
      <details className="model-group" open={draft.rangeRows.length > 0}>
        <summary>适用工况</summary>
        <p className="model-hint">选择工况参数键后填写已知上下限。仿真校验建议列表里的工况。</p>
        <MetadataRows kind="range" rows={draft.rangeRows} onChange={value => change('rangeRows', value)}
          fields={Object.entries(RANGE_FIELDS).map(([key, field]) => [key, `${field.label}（${field.unit}）`])} />
      </details>
      <details className="model-group">
        <summary>参数单位</summary>
        <p className="model-hint">使用参数输入栏标注的单位。常用参数和曲线保存时自动记录单位。</p>
        <MetadataRows kind="unit" rows={draft.unitRows} onChange={value => change('unitRows', value)} fields={unitFields} />
      </details>
      <label>说明<textarea value={draft.notes ?? ''} maxLength="3000" rows="2" onChange={event => change('notes', event.target.value)} /></label>
      <div className="model-actions"><button type="submit" className="cad-primary">保存型号</button>
        <button type="button" onClick={onCancel}>取消编辑</button></div>
    </fieldset>
  </form>
}

function CurvePreview({ kind, points }) {
  const { label, pressure } = CURVE_SPECS[kind]
  const right = 312, left = 38, top = 14, bottom = 106
  const maxFlow = Math.max(...points.map(point => point[0])) || 1
  const maxPressure = Math.max(...points.map(point => point[1])) || 1
  const coordinate = ([flow, value]) => [left + flow / maxFlow * (right - left), bottom - value / maxPressure * (bottom - top)]
  return <figure className="model-chart"><figcaption>{label}</figcaption>
    <svg viewBox="0 0 335 132" role="img" aria-label={label}>
      <title>{label}，横轴流量 L/min，纵轴{pressure} bar</title>
      <path d={`M${left},${top}V${bottom}H${right}`} stroke="currentColor" fill="none" />
      <text x={left - 4} y={top + 2} textAnchor="end">{Number(maxPressure.toPrecision(4))}</text>
      <text x={left - 4} y={bottom + 3} textAnchor="end">0</text>
      <text x={right} y={bottom + 13} textAnchor="end">{Number(maxFlow.toPrecision(4))} L/min</text>
      <text x={left + 4} y={top + 3}>{pressure} bar</text>
      <polyline points={points.map(point => coordinate(point).join(',')).join(' ')} fill="none" stroke="#115eae" strokeWidth="2" />
      {points.map((point, index) => {
        const [cx, cy] = coordinate(point)
        return <circle key={index} cx={cx} cy={cy} r="3" fill="#115eae"><title>{point[0]} L/min · {point[1]} bar</title></circle>
      })}
    </svg>
    </figure>
}

const displayValue = (value, field) => field?.options?.find(option => option.value === value)?.label
  ?? (typeof value === 'boolean' ? (value ? '开' : '关') : value)

function ProfileDetails({ model, definition }) {
  const fields = new Map(parameterFields(definition).map(field => [field.key, field]))
  const source = sourceLink(model.source)
  const ranges = Object.entries(model.ranges ?? {})
  const entries = Object.entries(model.params).filter(([key]) => !Object.hasOwn(CURVE_SPECS, key))
  return <>
    <header className="model-profile-title">
      <h3>{model.model}</h3><p>{model.manufacturer ? `${model.manufacturer} · ` : ''}{definition?.name ?? model.component_type}</p>
    </header>
    <dl className="model-facts">
      <div><dt>来源类别</dt><dd>{MODEL_SOURCES[model.source_kind]}{model.builtin && ' · 内置'}</dd></div>
      <div><dt>数据版本</dt><dd>{model.version}</dd></div>
      <div><dt>参数来源</dt><dd>{source ? <a href={source} target="_blank" rel="noreferrer">查看资料</a> : model.source}</dd></div>
    </dl>
    {model.notes && <p className="model-notes">{model.notes}</p>}
    {ranges.length > 0 && <dl className="model-facts">{ranges.map(([key, bounds]) => <div key={key}>
      <dt>{RANGE_FIELDS[key]?.label ?? key}</dt><dd>{rangeText(bounds)} {model.units?.[key] || RANGE_FIELDS[key]?.unit}</dd>
    </div>)}</dl>}
    <div className="model-charts">{Object.keys(CURVE_SPECS).map(key => model.params[key]?.length > 0 &&
      <CurvePreview key={key} kind={key} points={model.params[key]} />)}</div>
    {entries.length > 0 && <div className="model-table-scroll"><table className="model-param-table">
      <thead><tr><th>参数</th><th>数值</th><th>单位</th></tr></thead>
      <tbody>{entries.map(([key, value]) => <tr key={key}><th scope="row">{fields.get(key)?.label ?? key}</th>
        <td>{displayValue(value, fields.get(key))}</td><td>{model.units?.[key] || fields.get(key)?.unit}</td></tr>)}</tbody>
    </table></div>}
  </>
}

function downloadModels(filename, models) {
  const url = URL.createObjectURL(new Blob([modelsJson(models)], { type: 'application/json;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function ComponentModelLibrary({ catalog, lib, selectedComponent, onApply, onSave, onDelete }) {
  const definitions = useMemo(() => (lib?.components ?? []).filter(selectableDefinition), [lib])
  const defs = useMemo(() => new Map(definitions.map(definition => [definition.id, definition])), [definitions])
  const models = catalog?.models ?? []
  const [selectedId, setSelectedId] = useState(() => models.find(model => model.component_type === selectedComponent?.compId)?.id)
  const [search, setSearch] = useState('')
  const [type, setType] = useState('')
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const input = useRef(null)
  const query = search.trim().toLocaleLowerCase()
  const filtered = models.filter(model => (!type || model.component_type === type) && (!query ||
    [model.model, model.manufacturer, model.source, model.id, defs.get(model.component_type)?.name]
      .some(value => value?.toLocaleLowerCase().includes(query))))
  const model = filtered.find(entry => entry.id === selectedId) ?? filtered[0]
  const custom = models.filter(entry => !entry.builtin)
  const compatible = model && selectedComponent && model.component_type === selectedComponent.compId

  const startDraft = profile => { setDraft(prepareDraft(profile)); setMessage(null) }
  const reveal = id => { setType(''); setSearch(''); setSelectedId(id); setDraft(null) }
  const run = async action => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ text: await action() })
    } catch (error) {
      setMessage({ error: true, text: error.message || String(error) })
    } finally {
      setBusy(false)
    }
  }
  const handleImport = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await run(async () => {
      const imported = importModels(await file.text(), models)
      await onSave(imported)
      reveal(imported[0].id)
      return `已导入 ${imported.length} 个型号。`
    })
  }

  return <div className="model-workbench">
    <aside className="model-sidebar">
      <div className="model-filters">
        <label>搜索型号<input type="search" value={search} disabled={Boolean(draft)} placeholder="厂家、型号或元件"
          onChange={event => setSearch(event.target.value)} /></label>
        <label>元件类型<select value={type} disabled={Boolean(draft)} onChange={event => setType(event.target.value)}>
          <option value="">全部元件类型</option>
          {definitions.map(definition => <option value={definition.id} key={definition.id}>{definition.name}</option>)}
        </select></label>
      </div>
      <div className="model-results" aria-label="匹配的元件型号">
        {filtered.length ? filtered.map(entry => <button type="button" key={entry.id} disabled={busy || Boolean(draft)}
          className={entry.id === model?.id ? 'is-selected' : ''} aria-pressed={entry.id === model?.id}
          onClick={() => { setSelectedId(entry.id); setMessage(null) }}>
          <strong>{entry.model}</strong>
          <small>{entry.manufacturer || defs.get(entry.component_type)?.name} · {entry.builtin ? '内置' : MODEL_SOURCES[entry.source_kind]}</small>
        </button>) : <p className="model-hint">没有匹配的型号。</p>}
      </div>
      <div className="model-actions sidebar-actions">
        <button type="button" disabled={busy || Boolean(draft) || !definitions.length} onClick={() =>
          startDraft(blankModel(type || (defs.has(selectedComponent?.compId) ? selectedComponent.compId :
            (defs.has('pump') ? 'pump' : definitions[0].id))))}>新建型号</button>
        <button type="button" disabled={busy || Boolean(draft)} onClick={() => input.current?.click()}>导入型号 JSON</button>
        <button type="button" disabled={busy || !custom.length} onClick={() => run(() => {
          downloadModels('ro-designer-custom-models.json', custom)
          return `已导出 ${custom.length} 个自定义型号。`
        })}>导出自定义库</button>
        <input ref={input} type="file" hidden accept="application/json,.json" aria-label="型号 JSON 文件" onChange={handleImport} />
      </div>
    </aside>
    <section className="model-detail" aria-label={draft ? '编辑元件型号' : '型号资料'}>
      {message && <p className={message.error ? 'model-warning' : 'model-status'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      {draft ? <Editor draft={draft} definitions={definitions} definition={defs.get(draft.component_type)} busy={busy} onChange={setDraft}
        onCancel={() => { setDraft(null); setMessage(null) }} onSubmit={() => run(async () => {
          const next = draftProfile(draft, defs.get(draft.component_type))
          await onSave([next])
          reveal(next.id)
          return '型号已保存。'
        })} /> : model ? <>
          <ProfileDetails model={model} definition={defs.get(model.component_type)} />
          <div className="model-actions model-profile-actions">
            <button type="button" className="cad-primary" disabled={busy || !compatible} onClick={() => run(async () => {
              await onApply(model)
              return `已应用 ${model.model}。`
            })}>应用到选中元件</button>
            {!model.builtin && <button type="button" disabled={busy} onClick={() => startDraft(model)}>编辑型号</button>}
            <button type="button" disabled={busy} onClick={() => startDraft(copyModel(model))}>复制型号</button>
            <button type="button" disabled={busy} onClick={() => run(() => {
              downloadModels(`${model.id}.json`, [model])
              return '已导出当前型号。'
            })}>导出当前型号</button>
            {!model.builtin && <button type="button" className="model-danger" disabled={busy} onClick={() => {
              if (window.confirm(`删除自定义型号「${model.model}」？`)) run(async () => {
                await onDelete(model.id)
                setSelectedId(null)
                return '型号已删除。'
              })
            }}>删除型号</button>}
          </div>
          {!compatible && <p className="model-hint">{selectedComponent ? '当前元件类型与该型号不兼容。' : '选中同类型的设计元件后可应用此型号。'}</p>}
        </> : <p className="model-hint">选择或新建型号以查看参数。</p>}
    </section>
  </div>
}
