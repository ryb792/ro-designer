import React, { useEffect, useMemo, useState } from 'react'
import {
  asStep, defaultDynamicConfig, dynamicCsv, dynamicModeLabel, dynamicPreset, dynamicRequest, dynamicTargets,
  EVENT_LABELS, eventStateText, FLOW_COLUMNS, newDynamicEvent, PHASE_LABELS, STATUS_LABELS, TOTAL_COLUMNS,
  QUALITY_NUMERIC_SETTINGS, QUALITY_TOTAL_COLUMNS, qualityFlushTarget, qualityScenario,
} from './dynamicSimulation.js'
import { CONTROL_OUTPUT_LABELS, ELECTRICAL_FIELDS, RELAY_CONTACT_TEXT, controlRuleEntries,
  electricalColumns, electricalFieldValue } from './electricalControl.js'
import './dynamicSimulation.css'

const format = (value, digits = 3) => value == null ? '—' : Number(value.toFixed(digits)).toLocaleString('zh-CN')
const timeLabel = seconds => `${format(seconds, 2)} s`
const phaseText = phase => PHASE_LABELS[phase] || '常规采样'

function NumberField({ label, value, onChange, min = 0, max, required, placeholder }) {
  return <label className="dynamic-field">
    <span>{label}</span>
    <input type="number" value={value} min={min} max={max} step="any" required={required} placeholder={placeholder}
      onChange={event => onChange(event.target.value)} />
  </label>
}

function EventEditor({ events, targets, duration, setEvents }) {
  function change(index, patch) {
    setEvents(events.map((row, j) => j === index ? { ...row, ...patch } : row))
  }

  return <details className="dynamic-details" open={events.length > 0 || undefined}>
    <summary>工况事件{events.length ? ` · ${events.length} 项` : ''}</summary>
    {events.map((row, index) => {
      const target = targets.find(node => node.id === row.component_id)
      const field = target?.fields.find(item => item.key === row.parameter)
      const valueLabel = `事件 ${index + 1} ${field?.label || '目标值'}`
      return <div className="dynamic-event-editor" key={index}>
        <div className="dynamic-event-heading">
          <label className="dynamic-field"><span>元件</span>
            <select value={row.component_id} aria-label={`事件 ${index + 1} 元件`} required onChange={event => {
              const next = targets.find(node => node.id === event.target.value)
              if (next) change(index, { ...newDynamicEvent(next), time_s: row.time_s, repeat_interval_s: row.repeat_interval_s })
            }}>
              <option value="" hidden>选择元件</option>
              {targets.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}
            </select>
          </label>
          <button type="button" aria-label={`删除事件 ${index + 1}`} title="删除事件"
            onClick={() => setEvents(events.filter((_, j) => j !== index))}>×</button>
        </div>
        {target?.fields.length > 1 && <label className="dynamic-field"><span>设置项</span>
          <select aria-label={`事件 ${index + 1} 设置项`} value={row.parameter} onChange={event => {
            const key = event.target.value
            const value = key === 'tds_in' && !target.known(key) ? '' : String(target.param(key) ?? '')
            change(index, { parameter: key, value })
          }}>{target.fields.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
        </label>}
        <div className="dynamic-fields">
          <NumberField label={`事件 ${index + 1} 时间 (s)`} value={row.time_s} max={duration} required
            onChange={value => change(index, { time_s: value })} />
          <NumberField label={`事件 ${index + 1} 周期 (s)`} value={row.repeat_interval_s} min={0.1} placeholder="仅一次"
            onChange={value => change(index, { repeat_interval_s: value })} />
        </div>
        {field?.type === 'number' && <NumberField label={valueLabel} value={row.value} min={field.min} max={field.max}
          required={field.key !== 'tds_in'} placeholder={field.key === 'tds_in' ? '未知' : undefined}
          onChange={value => change(index, { value })} />}
        {field?.type === 'boolean' && <label className="dynamic-field"><span>{valueLabel}</span>
          <select value={row.value} required onChange={event => change(index, { value: event.target.value })}>
            <option value="true">开启</option><option value="false">关闭</option>
          </select>
        </label>}
        {field?.type === 'option' && <label className="dynamic-field"><span>{valueLabel}</span>
          <select value={row.value} required onChange={event => change(index, { value: event.target.value })}>
            {(field.options || []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>}
        {target?.wired && ['flush_kit', 'flush_valve_2way'].includes(target.kind) &&
          <p className="dynamic-context">该阀已接线，实际开关由电路或电脑板动作决定。</p>}
      </div>
    })}
    <button type="button" disabled={!targets.length} onClick={() => setEvents([...events, newDynamicEvent(targets[0])])}>
      添加工况事件
    </button>
  </details>
}

function plotPath(samples, series, pointX, pointY) {
  const commands = []
  let connected = false
  for (const row of samples) {
    const value = series.value(row)
    if (value == null || !Number.isFinite(value)) {
      connected = false
      continue
    }
    const x = pointX(row.time_s).toFixed(2)
    const y = pointY(value).toFixed(2)
    commands.push(connected && series.step ? `H${x}V${y}` : `${connected ? 'L' : 'M'}${x},${y}`)
    connected = true
  }
  return commands.join('')
}

function extent(samples, series, unit) {
  if (unit === 'step') return [0, 1]
  let min = 0, max = 0
  for (const sample of samples) {
    for (const item of series) {
      const value = item.value(sample)
      if (value == null || !Number.isFinite(value)) continue
      min = Math.min(value, min)
      max = Math.max(value, max)
    }
  }
  return min === max ? [min, max + 1] : [min, max]
}

function TimeChart({ label, samples, duration, series, timeIndex, unit }) {
  const width = 356, height = 110, left = 38, top = 12, right = 9, bottom = 21
  const plotWidth = width - left - right, plotHeight = height - top - bottom
  const current = samples[timeIndex]
  const selectedTime = current?.time_s || 0
  const [min, max] = extent(samples, series, unit)
  const pointX = time => left + time / (duration || 1) * plotWidth
  const pointY = value => top + (max - value) / (max - min) * plotHeight
  const hasData = series.some(item => samples.some(row => item.value(row) != null))
  return <figure className="dynamic-chart">
    <figcaption>{label}{unit !== 'step' && <span>{unit}</span>}</figcaption>
    {hasData ? <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {[min, (max + min) / 2, max].filter(tick => unit !== 'step' || tick !== 0.5).map(tick =>
        <g key={tick}>
          <line x1={left} x2={width - right} y1={pointY(tick)} y2={pointY(tick)} className="dynamic-gridline" />
          <text textAnchor="end" x={left - 5} y={pointY(tick) + 3}>{format(tick, 2)}</text>
        </g>)}
      {[0, duration / 2, duration].filter((time, index) => time !== 0 || index === 0).map(time =>
        <text key={time} x={pointX(time)} y={height - 5}
          textAnchor={time === 0 ? 'start' : time === duration ? 'end' : 'middle'}>{timeLabel(time)}</text>)}
      <line x1={pointX(selectedTime)} x2={pointX(selectedTime)} y1={top} y2={height - bottom} className="dynamic-cursor" />
      {series.map(item => <path key={item.label} fill="none" stroke={item.color} strokeWidth="1.7"
        vectorEffect="non-scaling-stroke" d={plotPath(samples, item, pointX, pointY)} />)}
      {current && series.filter(item => item.value(current) != null).map(item => <circle key={item.label}
        cx={pointX(selectedTime)} cy={pointY(item.value(current))} r="3" fill={item.color} stroke="#fff" />)}
    </svg> : <p className="dynamic-empty">暂无可绘制的数值</p>}
    <ul className="dynamic-series" aria-label={`${label}当前读数`}>{series.map(item => {
      const value = current ? item.value(current) : null
      return <li key={item.label}>
        <i style={{ backgroundColor: item.color }} /> <span>{item.label}</span>
        <b>{item.step && value != null ? item.states[value] : format(value)}</b>
      </li>
    })}</ul>
  </figure>
}

function controlSeries(samples, labels) {
  const groups = [
    ['pumps', '泵', ['停止', '运行'], '#3559a6'], ['valves', '阀门', ['关闭', '开启'], '#0d795a'],
    ['switches', '触点', ['断开', '闭合'], '#8053a5'], ['relay_closed', '继电器 NO', ['断开', '闭合'], '#a65b24'],
  ]
  const series = groups.flatMap(([field, type, states, color]) => [...new Set(samples.flatMap(row => Object.keys(row[field] || {})))].map(id => ({
    key: `${field}-${id}`, label: `${type} · ${labels.get(id) || id}`, color, states, step: true,
    value: row => asStep(field === 'switches' ? row[field]?.[id]?.contact : row[field]?.[id]),
    sense: field === 'switches' ? row => row[field]?.[id]?.pressure_bar : null,
  })))
  const rules = new Map()
  for (const row of samples) for (const { id, output } of controlRuleEntries(row.control_rules)) {
    const key = JSON.stringify([id, output])
    if (rules.has(key)) continue
    const getState = sample => sample.control_rules?.[id]?.[output]
    rules.set(key, {
      key, label: `${CONTROL_OUTPUT_LABELS[output] || output} · ${labels.get(id) || id}`,
      color: '#87501d', states: ['未动作', '已动作'], step: true,
      value: sample => asStep(getState(sample)?.energized),
      due: sample => getState(sample)?.due_s, nextEnergized: sample => getState(sample)?.next_energized,
    })
  }
  const electrical = electricalColumns(samples)
    .filter(({ id, key, states }) => states && !rules.has(JSON.stringify([id, key])))
    .map(({ id, key, label, states }) => ({
      key: JSON.stringify(['electrical', id, key]), label: `${label} · ${labels.get(id) || id}`,
      color: '#256d85', states, step: true,
      value: row => asStep(electricalFieldValue(row.electrical_status?.[id], key)),
    }))
  return [...series, ...rules.values(), ...electrical]
}

function ElectricalSnapshot({ sample, labels, onLocate }) {
  const devices = Object.entries(sample?.electrical_status || {})
  if (!devices.length) return null
  const labelFor = id => (labels.get(id) || id).replace(` · ${id}`, '')
  const capacity = sample.electrical_capacity
  const overloaded = capacity?.groups
    ? capacity.groups.some(group => group.ok === false)
    : capacity?.limit_a != null && capacity.draw_a > capacity.limit_a
  return <details className="dynamic-details dynamic-electrical" open>
    <summary>当前时刻电路状态 · {devices.length} 个元件</summary>
    {capacity && <p className={overloaded ? 'dynamic-note' : 'dynamic-context'}>
      已通电泵阀合计 {format(capacity.draw_a)} A{capacity.limit_a != null && ` · 电源额定 ${format(capacity.limit_a)} A`}
      {overloaded && ' · 电源负载超出额定值'}
    </p>}
    {capacity?.groups && (capacity.groups.length > 1 || capacity.groups.some(group => group.sources.length > 1)) && <ul className="dynamic-context">
      {capacity.groups.map(group => <li key={JSON.stringify(group.sources)}>
        {group.sources.map(labelFor).join('、')} · {format(group.draw_a)} A
        {group.limit_a != null && ` / ${format(group.limit_a)} A`}
        {group.ok === false && ' · 超出额定值'}
        {group.sources.length > 1 && ' · 分担电流未知'}
      </li>)}
    </ul>}
    <div className="dynamic-electrical-grid">{devices.map(([id, device]) => {
      const signals = ELECTRICAL_FIELDS.flatMap(({ key, label, states }) => {
        const value = electricalFieldValue(device, key)
        const text = typeof value === 'boolean' ? states?.[Number(value)] : RELAY_CONTACT_TEXT[value]
        return text ? [{ key, label, text, active: value === true }] : []
      })
      if (typeof device.circuit_controlled === 'boolean') {
        signals.unshift({ key: 'driver', label: '驱动', text: device.circuit_controlled ? '电路' : '手动参数' })
      }
      const running = sample.pumps?.[id], opened = sample.valves?.[id]
      if (typeof running === 'boolean') signals.push({ key: 'pump', label: '水泵', text: running ? '运行' : '停止', active: running })
      if (typeof opened === 'boolean') signals.push({ key: 'valve', label: '阀位', text: opened ? '开启' : '关闭', active: opened })
      return <section key={id} className="dynamic-electrical-card">
        <button type="button" onClick={() => onLocate?.(id)} title={labels.get(id) || id}>{labelFor(id)}</button>
        <dl>{signals.map(({ key, label, text, active }) => <div key={key}>
          <dt>{label}</dt><dd className={active ? 'dynamic-electrical-on' : undefined}>{text}</dd>
        </div>)}</dl>
      </section>
    })}</div>
  </details>
}

function nearestSample(samples, seconds) {
  let low = 0, high = samples.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (samples[mid].time_s <= seconds) low = mid
    else high = mid - 1
  }
  return low
}

function Timeline({ samples, events, labels, onLocate }) {
  const [timeIndex, setTimeIndex] = useState(0)
  const [eventIndex, setEventIndex] = useState('')
  const [control, setControl] = useState('')
  const current = samples[timeIndex]
  const duration = samples.at(-1)?.time_s || 0
  const selectedEvent = eventIndex === '' ? null : events[Number(eventIndex)]
  const controls = useMemo(() => controlSeries(samples, labels), [samples, labels])
  const activeControl = controls.find(item => item.key === control) || controls[0]
  const deadline = current && activeControl?.due?.(current)
  const nextOutput = current && activeControl?.nextEnergized?.(current)
  const nextAction = nextOutput === false ? '释放' : nextOutput === null ? '进入下一计时阶段' : '动作'
  const flushes = [...new Set(samples.flatMap(row => Object.keys(row.flush_source_tds_ppm || {})))].map(id => ({
    label: `冲洗源 · ${labels.get(id) || id}`, color: '#89681d', value: row => row.flush_source_tds_ppm?.[id],
  }))
  const charts = [
    { label: '压力', unit: 'bar', series: [
      { label: '桶表压', color: '#087f8c', value: row => row.tank_pressure_bar },
      ...(activeControl?.sense ? [{ label: '所选开关感压', color: '#8053a5', value: activeControl.sense }] : []),
    ] },
    { label: '储水量', unit: 'L', series: [{ label: '桶内储水', color: '#3559a6', value: row => row.tank_volume_l }] },
    { label: '支路流量', unit: 'L/min', series: FLOW_COLUMNS.map(([key, label, color]) => ({
      label, color, value: row => row.flows_lmin?.[key],
    })) },
    { label: 'TDS', unit: 'ppm', series: [{ label: '桶内水', color: '#087f8c', value: row => row.tank_tds_ppm }, ...flushes] },
  ]
  if (samples.some(row => row.quality)) charts.push(
    { label: '取水与冲洗水质', unit: 'ppm', series: [
      { label: '龙头出水', color: '#8053a5', value: row => row.quality?.faucet_tds_ppm },
      { label: '膜纯水侧', color: '#087f8c', value: row => row.quality?.permeate_tds_ppm },
      { label: '冲洗支路', color: '#89681d', value: row => row.quality?.flush_tds_ppm },
    ] },
    { label: '膜进水侧水质', unit: 'ppm', series: [
      { label: '膜进水侧', color: '#3559a6', value: row => row.quality?.feed_tds_ppm },
    ] },
    { label: '实际取水与冲洗流量', unit: 'L/min', series: [
      { label: '水质观测龙头', color: '#8053a5', value: row => row.quality?.faucet_flow_lmin },
      { label: '冲洗支路', color: '#89681d', value: row => row.quality?.flush_flow_lmin },
    ] },
  )

  return <div className="dynamic-timeline" data-testid="dynamic-timeline" data-sample-count={samples.length}>
    <div className="dynamic-time-control">
      <label htmlFor="dynamic-time-point">查看时间点</label>
      <output htmlFor="dynamic-time-point" data-time-s={current?.time_s}>
        {timeLabel(current?.time_s)} · {phaseText(current?.phase)}
      </output>
      <input type="range" id="dynamic-time-point" value={timeIndex} min="0" max={samples.length - 1}
        aria-valuetext={`${timeLabel(current?.time_s)} · ${phaseText(current?.phase)}`}
        onChange={event => setTimeIndex(Number(event.target.value))} />
    </div>
    <ElectricalSnapshot sample={current} labels={labels} onLocate={onLocate} />
    {events.length > 0 && <div className="dynamic-event-picker">
      <label className="dynamic-field"><span>事件详情</span>
        <select value={eventIndex} onChange={event => {
          const value = event.target.value
          setEventIndex(value)
          if (value !== '') setTimeIndex(nearestSample(samples, events[Number(value)].time_s))
        }}>
          <option value="">选择时序事件</option>
          {events.map((row, index) => <option key={index} value={index} data-testid="dynamic-event">
            {timeLabel(row.time_s)} · {EVENT_LABELS[row.kind] || row.kind}{row.component_id ? ` · ${row.component_id}` : ''}
          </option>)}
        </select>
      </label>
      {selectedEvent && <div className="dynamic-event-detail">
        <strong>{labels.get(selectedEvent.component_id) || selectedEvent.component_id || EVENT_LABELS[selectedEvent.kind]}</strong>
        <span>{selectedEvent.reason}</span>
        {(selectedEvent.before != null || selectedEvent.after != null) && <dl>
          <dt>切换前</dt><dd>{eventStateText(selectedEvent.before)}</dd>
          <dt>切换后</dt><dd>{eventStateText(selectedEvent.after)}</dd>
        </dl>}
        {selectedEvent.component_id && <button type="button" onClick={() => onLocate?.(selectedEvent.component_id)}>定位元件</button>}
      </div>}
    </div>}
    {controls.length > 0 && <label className="dynamic-field dynamic-control"><span>运行状态曲线</span>
      <select value={activeControl?.key || ''} onChange={event => setControl(event.target.value)}>
        {controls.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select>
    </label>}
    {Number.isFinite(deadline) && <p className="dynamic-context">计时中，预计于 {timeLabel(deadline)} {nextAction}。</p>}
    {charts.map(chart => <TimeChart key={chart.label} {...chart} samples={samples} duration={duration} timeIndex={timeIndex} />)}
    {activeControl && <TimeChart label="运行状态" samples={samples} duration={duration} timeIndex={timeIndex} unit="step"
      series={[activeControl]} />}
  </div>
}

function download(result, type, labels) {
  const files = { timeseries: '时序', events: '事件', summary: '摘要' }
  const url = URL.createObjectURL(new Blob([dynamicCsv(result, type, labels)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${result.quality ? '动态水质仿真' : '压力桶动态仿真'}-${files[type]}.csv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function formatTotal(key, value, unit) {
  if (value == null) return ['first_full_s', 'recovery_s', 'time_to_target_s'].includes(key) ? '时限内未达到' : '未知'
  const precision = key.endsWith('error_l') || key.endsWith('error_mg') || key.endsWith('residual')
  const number = precision && value !== 0 ? value.toExponential(2) : format(value, unit === 's' ? 1 : 3)
  return unit ? `${number} ${unit}` : number
}

function QualityResult({ quality, comparisonRuns, currentRunId }) {
  const candidates = comparisonRuns.filter(run => run.id !== currentRunId && run.result?.quality)
  const [comparisonId, setComparisonId] = useState('')
  const comparison = candidates.find(run => run.id === comparisonId)
  const comparedQuality = comparison?.result.quality
  const overview = QUALITY_TOTAL_COLUMNS.filter(([key]) => !key.includes('balance_error'))
  return <section className="dynamic-quality" aria-label="动态水质结果">
    <h3>动态水质预测</h3>
    <p className="dynamic-context">TDS 来自模型。达目标用时从首次实际取水开始计，目标设为 {format(quality.target_tds_ppm)} ppm。</p>
    <p className="dynamic-context">首杯已取 {format(quality.first_cup_collected_l)} / {format(quality.first_cup_l)} L
      {quality.first_cup_complete ? ' · 已取满' : ' · 未取满'}</p>
    {candidates.length > 0 && <label className="dynamic-field">对比历史水质结果
      <select aria-label="对比历史水质结果" value={comparison?.id || ''} onChange={event => setComparisonId(event.target.value)}>
        <option value="">选择一条已有结果</option>
        {candidates.map(run => <option key={run.id} value={run.id}>{run.name}</option>)}
      </select>
    </label>}
    {comparedQuality ? <div className="dynamic-quality-table"><table>
      <thead><tr><th>指标</th><th>当前</th><th>{comparison.name}</th></tr></thead>
      <tbody>{overview.map(([key, label, unit]) => <tr key={key}>
        <th scope="row">{label}</th><td>{formatTotal(key, quality[key], unit)}</td>
        <td>{formatTotal(key, comparedQuality[key], unit)}</td>
      </tr>)}</tbody>
    </table></div> : <dl className="dynamic-totals">{overview.map(([key, label, unit]) => <div key={key}>
      <dt>{label}</dt><dd>{formatTotal(key, quality[key], unit)}</dd>
    </div>)}</dl>}
    <details className="dynamic-details"><summary>水质守恒检查</summary>
      <dl>{QUALITY_TOTAL_COLUMNS.filter(([key]) => key.includes('balance_error')).map(([key, label, unit]) => <div key={key}>
        <dt>{label}</dt><dd>{formatTotal(key, quality[key], unit)}</dd>
      </div>)}</dl>
      {quality.solute_balance_error_mg == null && <p className="dynamic-context">部分流体初始浓度或水源浓度未知。</p>}
    </details>
  </section>
}

function DynamicResult({ result, mode, labels, onLocate, settingsChanged, comparisonRuns, currentRunId }) {
  const completed = result.status === 'completed'
  const hasSamples = result.samples?.length > 0
  return <section className="dynamic-result" data-testid="dynamic-result" data-status={result.status}>
    <div className="dynamic-result-heading">
      <h2>动态结果</h2>
      <span className={completed ? 'dynamic-complete' : 'dynamic-partial'} role="status">{STATUS_LABELS[result.status]}</span>
    </div>
    {settingsChanged && <p className="dynamic-note" role="status">设置已调整。下方结果来自上次运行。</p>}
    <p className="dynamic-context">{dynamicModeLabel(result.mode || mode)}{result.elapsed_s != null && ` · 已计算 ${timeLabel(result.elapsed_s)}`}</p>
    {!completed && hasSamples && <p className="dynamic-note">图表与导出仅包含已经计算的时段。</p>}
    {(result.diagnostics || []).map((item, index) => <p className="dynamic-note" role="alert" key={index}>
      {timeLabel(item.time_s)} · {item.message}
    </p>)}
    {hasSamples && <>
      {result.quality && <QualityResult quality={result.quality} comparisonRuns={comparisonRuns} currentRunId={currentRunId} />}
      <dl className="dynamic-totals">
        {TOTAL_COLUMNS.slice(0, 11).map(([key, label, unit]) => <div key={key}>
          <dt>{label}</dt><dd>{formatTotal(key, result.totals[key], unit)}</dd>
        </div>)}
      </dl>
      <div className="dynamic-downloads">
        {[['timeseries', '时序'], ['events', '事件'], ['summary', '摘要']].map(([type, label]) =>
          <button type="button" key={type} onClick={() => download(result, type, labels)}>导出{label} CSV</button>)}
      </div>
      <Timeline key={`${result.input_fingerprint}-${result.status}-${result.elapsed_s}`} samples={result.samples}
        events={result.events || []} labels={labels} onLocate={onLocate} />
    </>}
    {((result.assumptions || []).length > 0 || hasSamples) && <details className="dynamic-details">
      <summary>模型假设与守恒检查</summary>
      <ul>{(result.assumptions || []).map(message => <li key={message}>{message}</li>)}</ul>
      {hasSamples && <dl>{TOTAL_COLUMNS.slice(11).map(([key, label, unit]) => <div key={key}>
        <dt>{label}</dt><dd>{formatTotal(key, result.totals[key], unit)}</dd>
      </div>)}</dl>}
      {result.warnings?.length > 0 && <ul>{result.warnings.map(message => <li key={message}>{message}</li>)}</ul>}
      {result.input_fingerprint && <p className="dynamic-fingerprint">方案与设置指纹 {result.input_fingerprint}</p>}
    </details>}
  </section>
}

function QualitySettings({ config, targets, mode, onChange }) {
  const quality = config.quality
  const setQuality = (key, value) => onChange({ ...config, quality: { ...quality, [key]: value } })
  const flush = qualityFlushTarget(targets)
  const setting = (key, label, unit) => <NumberField key={key} label={`${label} (${unit})`} value={quality[key]}
    min={['product_volume_l', 'feed_volume_l', 'first_cup_l'].includes(key) ? 0.000001 : 0}
    placeholder={key === 'initial_product_tds_ppm' ? '估计 12' : key === 'initial_feed_tds_ppm' ? '用进水参数估计' : undefined}
    onChange={value => setQuality(key, value)} />
  return <section className="dynamic-quality" aria-label="动态水质设置">
    <label className="cad-option"><input type="checkbox" checked={quality.enabled}
      onChange={event => setQuality('enabled', event.target.checked)} />启用动态水质</label>
    {quality.enabled && <>
      <div className="dynamic-presets" aria-label="水质工况预设">
        <button type="button" disabled={!targets.faucets.length} onClick={() => onChange(qualityScenario('draw', config, targets))}>直接取水</button>
        <button type="button" disabled={!flush || !targets.faucets.length} onClick={() => onChange(qualityScenario('preflush', config, targets))}>先冲洗后取水</button>
        <button type="button" disabled={!flush || !targets.faucets.length} onClick={() => onChange(qualityScenario('overlap', config, targets))}>同时冲洗与取水</button>
      </div>
      {flush?.node.kind === 'flush_kit' && <p className="dynamic-context">此方案使用浓水侧旁通冲洗。纯水置换需要连接纯水冲洗阀。</p>}
      <div className="dynamic-fields">
        {QUALITY_NUMERIC_SETTINGS.slice(0, 3).map(([key, label, unit]) => setting(key, label, unit))}
        <label className="dynamic-field">水质观测龙头<select aria-label="水质观测龙头" value={quality.faucet_id}
          onChange={event => setQuality('faucet_id', event.target.value)}>
          <option value="">全部龙头（按出水量）</option>
          {targets.faucets.map(tap => <option key={tap.id} value={tap.id}>{tap.label}</option>)}
        </select></label>
        {quality.faucet_id && <NumberField label="龙头标定流量 (L/min)" value={quality.draw_rated_lmin} min={0.001} max={60}
          placeholder="使用元件值" onChange={value => setQuality('draw_rated_lmin', value)} />}
      </div>
      <p className="dynamic-context">实际取水流量由压力、阻力和龙头开度计算。冲洗与取水时间可在「工况事件」调整。</p>
      <details className="dynamic-details">
        <summary>初始状态、滞留容积与扩散参数</summary>
        <label className="dynamic-field">管路初始状态<select aria-label="管路初始状态" value={quality.initial_fill}
          onChange={event => setQuality('initial_fill', event.target.value)}>
          <option value="full">满管</option><option value="empty">空管</option>
        </select></label>
        <div className="dynamic-fields">
          {QUALITY_NUMERIC_SETTINGS.slice(3).filter(([key]) => mode !== 'assembly' || key !== 'schematic_pipe_volume_l')
            .map(([key, label, unit]) => setting(key, label, unit))}
        </div>
        <p className="dynamic-context">未实测的膜壳容积、初始浓度和停机扩散系数按界面参考值估计。</p>
      </details>
    </>}
  </section>
}

export default function DynamicSimulation({ graph, lib, mode, onRun, onCancel, busy, result, resultGraph, resultConfig,
  comparisonRuns = [], currentRunId, onLocate }) {
  const targets = useMemo(() => dynamicTargets(graph, lib), [graph, lib])
  const original = useMemo(() => defaultDynamicConfig(targets), [targets])
  const referenceKey = JSON.stringify(original)
  const targetKey = targets.timerTargets.map(node => node.id).join('\u0000')
  const [config, setConfig] = useState(original)
  const [lastRun, setLastRun] = useState(null)
  const labels = useMemo(() => {
    const nodes = resultGraph ? dynamicTargets(resultGraph, lib).info : targets.info
    return new Map(nodes.map(node => [node.id, node.label]))
  }, [resultGraph, lib, targets])
  useEffect(() => setConfig(JSON.parse(referenceKey)), [referenceKey, targetKey])

  function set(key, value) {
    setConfig(current => ({ ...current, [key]: value }))
  }

  const unsupported = targets.tanks.length !== 1 || targets.tanks[0].param('mode') !== 'charging'
  const hasHigh = targets.switchNodes.some(node => node.kind === 'high_switch')
  const hasFaucet = targets.info.some(node => node.kind === 'faucet')
  const request = JSON.stringify(dynamicRequest(config, targets))
  const tank = targets.tanks[0]

  return <div className="dynamic-simulation">
    <p className="dynamic-context">{dynamicModeLabel(mode)}</p>
    {unsupported && <p className="dynamic-note">动态模式需要一个已接入使用的压力桶。其它方案可在稳态模式分析。</p>}
    <form onSubmit={async event => {
      event.preventDefault()
      const runResult = await onRun(JSON.parse(request))
      if (runResult) setLastRun(request)
    }}>
      <fieldset disabled={busy || unsupported}>
        <div className="dynamic-presets" aria-label="动态仿真预设">
          <button type="button" onClick={() => setConfig(dynamicPreset('fill', targets))}>空桶充满</button>
          <button type="button" disabled={!hasHigh || !hasFaucet}
            onClick={() => setConfig(dynamicPreset('draw', targets))}>满桶取水重启</button>
          <button type="button" disabled={!targets.manualFlush && !targets.control}
            onClick={() => setConfig(dynamicPreset('flush', targets))}>定时纯水冲洗</button>
        </div>
        {targets.wiredPureFlush && !targets.manualFlush && !targets.control &&
          <p className="dynamic-context">纯水冲洗阀已接线，运行时按现有电路和继电器模式动作。</p>}
        <div className="dynamic-fields">
          <label className="dynamic-field"><span>初始条件</span>
            <select value={config.initialKind} onChange={event => setConfig({ ...config, initialKind: event.target.value,
              initialValue: event.target.value === original.initialKind ? original.initialValue : '' })}>
              <option value="pressure_bar">桶表压</option><option value="volume_l">储水量</option>
            </select>
          </label>
          <NumberField label={config.initialKind === 'volume_l' ? '初始储水量 (L)' : '初始桶表压 (bar)'}
            value={config.initialValue} required onChange={value => set('initialValue', value)} />
          <NumberField label="总时长 (s)" value={config.duration} min={0.1} max={86400} required onChange={value => set('duration', value)} />
          <NumberField label="初始桶水 TDS (ppm)" value={config.tds} placeholder="未知" onChange={value => set('tds', value)} />
        </div>
        <details className="dynamic-details">
          <summary>压力桶、触点与采样设置</summary>
          <div className="dynamic-fields">
            <NumberField label="有效总容积 (L)" value={config.capacity} min={0.000001}
              placeholder={tank ? `${format(tank.param('volume_g'), 2)} 美制加仑换算` : undefined}
              onChange={value => set('capacity', value)} />
            <NumberField label="空桶预充表压 (bar)" value={config.precharge} onChange={value => set('precharge', value)} />
            <NumberField label="额定表压 (bar)" value={config.rated} placeholder="按所选型号填写" onChange={value => set('rated', value)} />
          </div>
          {targets.switchNodes.map(node => <label key={node.id} className="dynamic-field"><span>初始触点 · {node.label}</span>
            <select value={config.contacts[node.id] ?? ''} onChange={event => set('contacts', { ...config.contacts, [node.id]: event.target.value })}>
              <option value="">由实际感压判断</option>
              <option value="closed">闭合</option><option value="open">断开</option>
              {typeof node.param('contact_now') === 'boolean' && <option value={String(node.param('contact_now'))}>沿用方案状态</option>}
            </select>
          </label>)}
          <div className="dynamic-fields">
            <NumberField label="步长上限 (s)" value={config.maxStep} min={0.1} max={60} onChange={value => set('maxStep', value)} />
            <NumberField label="采样间隔 (s)" value={config.sampleInterval} min={0.01} placeholder="自动" onChange={value => set('sampleInterval', value)} />
          </div>
        </details>
        <QualitySettings config={config} targets={targets} mode={mode} onChange={setConfig} />
        <EventEditor events={config.events} targets={targets.timerTargets} duration={config.duration} setEvents={rows => set('events', rows)} />
      </fieldset>
      <div className="dynamic-run-actions">
        <button type="submit" className="cad-primary" disabled={busy || unsupported}>{busy ? '计算中…' : '运行动态仿真'}</button>
        {busy && <button type="button" onClick={onCancel}>取消运行</button>}
      </div>
    </form>
    {result && <DynamicResult result={result} mode={mode} labels={labels} onLocate={onLocate}
      comparisonRuns={comparisonRuns} currentRunId={currentRunId}
      settingsChanged={resultConfig ? JSON.stringify(resultConfig) !== request : lastRun != null && lastRun !== request} />}
  </div>
}
