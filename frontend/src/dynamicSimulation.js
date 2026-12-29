import { recordsCsv } from './cutList.js'
import { RELAY_CONTACT_TEXT, electricalColumns, electricalFieldValue } from './electricalControl.js'

const US_GALLON_L = 3.785411784
const AMBIENT_BAR = 1.01325

export const FLOW_COLUMNS = [
  ['tank', '桶净流量', '#087f8c'], ['inlet', '进水', '#3559a6'], ['membrane', '膜产水', '#0d795a'],
  ['faucet', '龙头取水', '#8053a5'], ['waste', '排水', '#b7522b'], ['flush', '冲洗', '#89681d'],
]

export const TOTAL_COLUMNS = [
  ['first_full_s', '首次充满', 's'], ['recovery_s', '取水后回充', 's'],
  ['inlet_l', '进水', 'L'], ['membrane_l', '膜产水', 'L'], ['faucet_l', '龙头取水', 'L'],
  ['waste_l', '排水', 'L'], ['flush_l', '冲洗流经水量', 'L'], ['tank_l', '储量变化', 'L'],
  ['pump_runtime_s', '泵运行时间', 's'], ['pump_starts', '泵启动', '次'], ['pump_stops', '泵停止', '次'],
  ['water_balance_error_l', '水量守恒误差', 'L'], ['tank_salt_balance_error_mg', '桶盐量守恒误差', 'mg'],
  ['tank_salt_in_mg', '入桶盐量', 'mg'], ['tank_salt_out_mg', '出桶盐量', 'mg'],
  ['max_hydraulic_residual', '最大水力求解残差', ''],
]

export const QUALITY_TOTAL_COLUMNS = [
  ['first_cup_avg_tds_ppm', '首杯平均 TDS', 'ppm'], ['first_cup_peak_tds_ppm', '首杯峰值 TDS', 'ppm'],
  ['first_cup_collected_l', '首杯已取水量', 'L'], ['time_to_target_s', '稳定达到目标用时', 's'],
  ['draw_to_target_l', '达到目标前的取水量', 'L'], ['drain_to_target_l', '达到目标前的排水量', 'L'],
  ['flush_l', '冲洗流经水量', 'L'], ['flush_start_tds_ppm', '冲洗开始时膜壳纯水 TDS', 'ppm'],
  ['flush_end_tds_ppm', '冲洗结束时膜壳纯水 TDS', 'ppm'],
  ['flush_feed_start_tds_ppm', '冲洗开始时膜壳进水 TDS', 'ppm'],
  ['flush_feed_end_tds_ppm', '冲洗结束时膜壳进水 TDS', 'ppm'],
  ['water_balance_error_l', '水质模型水量守恒误差', 'L'], ['solute_balance_error_mg', '水质模型溶质守恒误差', 'mg'],
]

const QUALITY_SERIES_COLUMNS = [
  ['faucet_tds_ppm', '取水 TDS (ppm)'], ['permeate_tds_ppm', '膜纯水侧 TDS (ppm)'],
  ['feed_tds_ppm', '膜进水侧 TDS (ppm)'], ['flush_tds_ppm', '冲洗支路 TDS (ppm)'],
  ['faucet_flow_lmin', '实际取水流量 (L/min)'], ['product_volume_l', '纯水侧滞留水 (L)'],
  ['flush_flow_lmin', '实际冲洗流量 (L/min)'],
]

export const QUALITY_NUMERIC_SETTINGS = [
  ['idle_s', '停机时长', 's', '0'], ['first_cup_l', '首杯水体积', 'L', '0.25'],
  ['target_tds_ppm', '目标 TDS', 'ppm', '50'], ['initial_product_tds_ppm', '初始纯水 TDS', 'ppm', ''],
  ['initial_feed_tds_ppm', '膜壳初始进水 TDS', 'ppm', ''], ['feed_volume_l', '膜壳进水腔容积', 'L', '0.08'],
  ['product_volume_l', '膜壳纯水腔容积', 'L', '0.018'], ['schematic_pipe_volume_l', '原理图纯水管总容积', 'L', '0.025'],
  ['diffusion_lps', '停机扩散交换系数', 'L/s', '0.00002'],
]

export const EVENT_LABELS = {
  external_change: '工况切换', contact_change: '触点切换', pump_start: '泵启动', pump_stop: '泵停止',
  valve_change: '阀门切换', tank_empty: '排空', tank_charging: '开始储水', rated_pressure: '桶压力或储量达到上限',
  relay_change: '继电器触点切换', control_output_change: '电脑板输出切换',
  electrical_power_change: '供电切换', electrical_signal_change: '输入信号切换', relay_coil_change: '线圈通断',
}

const EVENT_FIELDS = {
  faucet: [['open_pct', '龙头开度 (%)', 'number', 0, 100], ['q_rated', '龙头标定流量 (L/min)', 'number', 0.001, 60]],
  inlet: [['p_in', '进水表压 (bar)', 'number', 0], ['tds_in', '进水 TDS (ppm)', 'number', 0]],
  flush_valve_2way: [['open', '冲洗阀相位', 'boolean']],
  flush_kit: [['open_pct', '冲洗阀开度 (%)', 'number', 0, 100]],
  controller: [['action', '电脑板动作', 'option']],
  power: [['enabled', '仿真供电', 'boolean']],
}

export const STATUS_LABELS = { completed: '已完成', stopped: '提前停止', cancelled: '已取消' }
export const PHASE_LABELS = { before: '切换前', after: '切换后' }

const fieldValue = value => value == null ? '' : String(value)
const optionalNumber = value => value === '' ? undefined : Number(value)
const actionText = { make_water: '制水', standby: '待机', pure_flush: '纯水冲洗', flushing: '冲洗' }

export function dynamicModeLabel(mode) {
  return mode === 'assembly' ? '三维装配 · 实际管长、内径与高差' : '原理图 · 未计入三维装配水管'
}

export function dynamicTargets(graph, lib) {
  const defs = new Map(lib.components.map(def => [def.id, def]))
  const info = graph.nodes.filter(node => defs.has(node.component_id)).map(node => {
    const def = defs.get(node.component_id)
    const known = key => node.params != null && Object.hasOwn(node.params, key)
    const param = key => known(key) ? node.params[key] : def.params?.find(item => item.key === key)?.default
    const wired = graph.edges.some(edge => [
      [edge.from_node, edge.from_port], [edge.to_node, edge.to_port],
    ].some(([id, port]) => id === node.id && (port === 'e_plus' || port === 'e_minus')))
    const fields = (EVENT_FIELDS[node.component_id] || []).map(([key, label, type, min, max]) => ({
      key, label, type, min, max, options: def.params?.find(item => item.key === key)?.options,
    }))
    return { id: node.id, kind: node.component_id, label: `${def.name} · ${node.id}`, param, known, fields, wired }
  })
  const tanks = info.filter(target => target.kind === 'tank')
  const switchNodes = info.filter(target => ['high_switch', 'low_switch'].includes(target.kind))
  const timerTargets = info.filter(target => target.fields.length)
  const manualFlush = info.find(target => target.kind === 'flush_valve_2way' && !target.wired)
  const wiredPureFlush = info.some(target => target.kind === 'flush_valve_2way' && target.wired)
  const flushKit = info.find(target => target.kind === 'flush_kit' && !target.wired)
  const control = info.find(target => target.kind === 'controller'
    && (target.param('control_rules')?.o_flush?.source ?? 'mode') === 'mode' && graph.edges.some(edge => {
    const output = edge.from_node === target.id && /^o_flush_[pm]$/.test(edge.from_port)
      ? edge.to_node : edge.to_node === target.id && /^o_flush_[pm]$/.test(edge.to_port) ? edge.from_node : null
    return info.some(node => node.id === output && node.kind === 'flush_valve_2way')
  }))
  return { info, tanks, switchNodes, timerTargets, manualFlush, wiredPureFlush, flushKit, control,
    faucets: info.filter(target => target.kind === 'faucet') }
}

export function defaultDynamicConfig(targets) {
  const tank = targets.tanks[0]
  return {
    initialKind: 'pressure_bar', initialValue: fieldValue(tank?.param('p_now')),
    capacity: fieldValue(tank?.param('capacity_l')), precharge: fieldValue(tank?.param('p_pre')),
    rated: fieldValue(tank?.param('rated_bar')), tds: fieldValue(tank?.known('tds_tank') ? tank.param('tds_tank') : null),
    contacts: Object.fromEntries(targets.switchNodes.map(node => [node.id,
      node.known('contact_now') ? fieldValue(node.param('contact_now')) : ''])),
    duration: '3600', maxStep: '5', sampleInterval: '', events: [],
    quality: { enabled: false, initial_fill: 'full', faucet_id: targets.faucets[0]?.id ?? '', draw_rated_lmin: '',
      ...Object.fromEntries(QUALITY_NUMERIC_SETTINGS.map(([key, , , value]) => [key, value])) },
  }
}

function event(at, node, parameter, value) {
  return { time_s: String(at), component_id: node.id, parameter, value: fieldValue(value), repeat_interval_s: '' }
}

export function newDynamicEvent(node) {
  const field = node.fields[0]
  return event(0, node, field.key, field.key === 'tds_in' && !node.known(field.key) ? null : node.param(field.key))
}

function fillVolume(capacity, pressure, precharge) {
  return capacity * Math.max(0, (pressure - precharge) / (pressure + AMBIENT_BAR))
}

export function dynamicPreset(name, targets) {
  const config = defaultDynamicConfig(targets)
  const tank = targets.tanks[0]
  const faucets = targets.info.filter(target => target.kind === 'faucet')
  const high = targets.switchNodes.find(node => node.kind === 'high_switch')
  config.events = faucets.map(node => event(0, node, 'open_pct', 0))
  if (name === 'fill') {
    config.initialKind = 'volume_l'
    config.initialValue = '0'
    config.tds = ''
    for (const node of targets.switchNodes) if (node.kind === 'high_switch') config.contacts[node.id] = 'closed'
    if (targets.manualFlush) config.events.push(event(0, targets.manualFlush, 'open', false))
    if (targets.control) config.events.push(event(0, targets.control, 'action', 'make_water'))
    return config
  }
  config.initialValue = fieldValue(high?.param('p_off') ?? tank?.param('p_now'))
  for (const node of targets.switchNodes) if (node.kind === 'high_switch') config.contacts[node.id] = 'open'
  if (name === 'draw' && faucets.length && high) {
    const faucet = faucets[0]
    const precharge = Number(config.precharge)
    const capacity = Number(config.capacity || tank?.param('volume_g') * US_GALLON_L)
    const upper = fillVolume(capacity, high.param('p_off'), precharge)
    const lower = fillVolume(capacity, high.param('p_on'), precharge)
    const estimatedFlow = faucet.param('q_rated') * Math.sqrt(high.param('p_on') / faucet.param('dp_rated'))
    const dispenseTime = Math.max(15, Math.min(600, Math.ceil(1.4 * 60 * (upper - lower) / estimatedFlow) || 60))
    config.events.push(event(30, faucet, 'open_pct', 100), event(30 + dispenseTime, faucet, 'open_pct', 0))
    if (targets.manualFlush) config.events.push(event(0, targets.manualFlush, 'open', false))
    if (targets.control) config.events.push(event(0, targets.control, 'action', 'make_water'))
  }
  if (name === 'flush') {
    config.duration = '90'
    const valve = targets.manualFlush
    if (valve) {
      config.events.push(event(0, valve, 'open', false), event(10, valve, 'open', true), event(40, valve, 'open', false))
    } else if (targets.control) {
      const controller = targets.control
      config.events.push(event(10, controller, 'action', 'pure_flush'), event(40, controller, 'action', controller.param('action')))
    }
  }
  return config
}

export function qualityFlushTarget(targets) {
  if (targets.control) return { node: targets.control, parameter: 'action', open: 'pure_flush', close: 'make_water' }
  if (targets.manualFlush) return { node: targets.manualFlush, parameter: 'open', open: true, close: false }
  if (targets.flushKit) return { node: targets.flushKit, parameter: 'open_pct', open: 100, close: 0 }
  return null
}

export function qualityScenario(name, config, targets) {
  const faucet = targets.faucets.find(node => node.id === config.quality.faucet_id) ?? targets.faucets[0]
  const flush = qualityFlushTarget(targets)
  if (!faucet || (name !== 'draw' && !flush)) return config
  const flushEnd = 20
  const start = name === 'preflush' ? flushEnd : 0
  const events = targets.faucets.filter(node => node.id !== faucet.id).map(node => event(0, node, 'open_pct', 0))
  if (start > 0) events.push(event(0, faucet, 'open_pct', 0))
  if (flush) {
    events.push(event(0, flush.node, flush.parameter, name === 'draw' ? flush.close : flush.open))
    if (name !== 'draw') events.push(event(flushEnd, flush.node, flush.parameter, flush.close))
  }
  events.push(event(start, faucet, 'open_pct', 100), event(start + 90, faucet, 'open_pct', 0))
  return { ...config, duration: '120', events, quality: { ...config.quality, enabled: true, faucet_id: faucet.id } }
}

export function dynamicRequest(config, targets) {
  const numeric = { capacity_l: config.capacity, precharge_bar: config.precharge, rated_bar: config.rated }
  const initial_state = {
    [config.initialKind]: Number(config.initialValue), tds_ppm: optionalNumber(config.tds) ?? null,
    contacts: Object.fromEntries(Object.entries(config.contacts).map(([id, state]) => [
      id, state === '' ? null : state === 'true' || state === 'closed',
    ])),
  }
  for (const [key, value] of Object.entries(numeric)) {
    if (value !== '') initial_state[key] = optionalNumber(value)
  }
  const quality = config.quality
  const faucet = targets.faucets.find(node => node.id === quality?.faucet_id)
  const drawRate = optionalNumber(quality?.draw_rated_lmin ?? '')
  const explicitRate = faucet && config.events.some(row => row.component_id === faucet.id && row.parameter === 'q_rated'
    && Number(row.time_s) === 0)
  const eventsToSend = quality?.enabled && faucet && drawRate != null && !explicitRate
    ? [event(0, faucet, 'q_rated', drawRate), ...config.events] : config.events
  const events = eventsToSend.map(row => {
    const field = targets.timerTargets.find(node => node.id === row.component_id)?.fields.find(field => field.key === row.parameter)
    const value = field?.type === 'boolean' ? row.value === 'true'
      : field?.type === 'number' ? optionalNumber(row.value) ?? null : row.value
    const repeat = optionalNumber(row.repeat_interval_s)
    return {
      time_s: Number(row.time_s), component_id: row.component_id, parameter: row.parameter, value,
      ...(repeat != null ? { repeat_interval_s: repeat } : {}),
    }
  })
  const integrator_options = {}
  if (config.maxStep !== '') integrator_options.max_step_s = Number(config.maxStep)
  if (config.sampleInterval !== '') integrator_options.sample_interval_s = Number(config.sampleInterval)
  const request = { duration_s: Number(config.duration), initial_state, events, integrator_options }
  if (quality?.enabled) request.quality = { enabled: true, initial_fill: quality.initial_fill,
    ...(faucet ? { faucet_id: faucet.id } : {}),
    ...Object.fromEntries(QUALITY_NUMERIC_SETTINGS.flatMap(([key]) => {
      const value = optionalNumber(quality[key] ?? '')
      return value === undefined ? [] : [[key, value]]
    })),
  }
  return request
}

export function eventStateText(state) {
  if (state == null) return '—'
  if (typeof state === 'boolean') return state ? '开' : '关'
  if (typeof state === 'object') {
    const contact = state.contact == null ? '触点未知' : state.contact ? '触点闭合' : '触点断开'
    const pressure = state.pressure_bar == null ? '感压未知' : `${Number(state.pressure_bar.toFixed(4))} bar`
    return `${contact} · ${pressure}`
  }
  return actionText[state] || String(state)
}

export function dynamicCsv(result, type, labels = new Map()) {
  const samples = result.samples || []
  const events = result.events || []
  const controlIds = name => [...new Set(samples.flatMap(row => Object.keys(row[name] || {})))].sort()
  const nodeLabel = id => labels.get(id) || id
  if (type === 'timeseries') {
    const pumps = controlIds('pumps'), valves = controlIds('valves'), switches = controlIds('switches')
    const flushSources = controlIds('flush_source_tds_ppm')
    const qualityColumns = result.quality ? QUALITY_SERIES_COLUMNS : []
    const circuitColumns = electricalColumns(samples)
    return recordsCsv([
      ['时间 (s)', '采样相位', '桶储水量 (L)', '桶表压 (bar)', '桶口表压 (bar)', '桶水 TDS (ppm)', '桶盐量 (mg)',
        ...FLOW_COLUMNS.map(([, label]) => `${label} (L/min)`),
        ...pumps.map(id => `泵 ${nodeLabel(id)} (1=运行)`), ...valves.map(id => `阀 ${nodeLabel(id)} (1=开)`),
        ...switches.flatMap(id => [`开关 ${nodeLabel(id)} (1=闭合)`, `感压 ${nodeLabel(id)} (bar)`]),
        ...flushSources.map(id => `冲洗进水 ${nodeLabel(id)} TDS (ppm)`), ...qualityColumns.map(([, label]) => label),
        ...circuitColumns.map(({ id, label, states }) => `${nodeLabel(id)} ${label}${states ? ` (1=${states[1]})` : ''}`)],
      ...samples.map(row => [row.time_s, PHASE_LABELS[row.phase], row.tank_volume_l, row.tank_pressure_bar,
        row.tank_port_pressure_bar, row.tank_tds_ppm, row.tank_salt_mg,
        ...FLOW_COLUMNS.map(([key]) => row.flows_lmin?.[key]),
        ...pumps.map(id => asStep(row.pumps?.[id])), ...valves.map(id => asStep(row.valves?.[id])),
        ...switches.flatMap(id => [asStep(row.switches?.[id]?.contact), row.switches?.[id]?.pressure_bar]),
        ...flushSources.map(id => row.flush_source_tds_ppm?.[id]), ...qualityColumns.map(([key]) => row.quality?.[key]),
        ...circuitColumns.map(({ id, key, states }) => {
          const value = electricalFieldValue(row.electrical_status?.[id], key)
          return states ? asStep(value) : RELAY_CONTACT_TEXT[value]
        })]),
    ])
  }
  if (type === 'events') return recordsCsv([
    ['时间 (s)', '事件', '元件 ID', '元件', '切换前', '切换后', '原因'],
    ...events.map(row => [row.time_s, EVENT_LABELS[row.kind] || row.kind, row.component_id,
      nodeLabel(row.component_id), row.before == null ? null : eventStateText(row.before),
      row.after == null ? null : eventStateText(row.after), row.reason]),
  ])
  return recordsCsv([
    ['项目', '数值', '单位'], ['状态', STATUS_LABELS[result.status]], ['计算依据', dynamicModeLabel(result.mode)],
    ['仿真目标时长', result.duration_s, 's'], ['实际计算到', result.elapsed_s, 's'],
    ['方案与设置指纹', result.input_fingerprint],
    ...TOTAL_COLUMNS.map(([key, name, unit]) => [name, result.totals?.[key], unit]),
    ...qualitySummaryCsvRows(result.quality),
    ...(result.assumptions || []).map(message => ['模型假设', message, '']),
    ...(result.diagnostics || []).map(({ message }) => ['诊断', message, '']),
  ].map(row => row.length === 2 ? [...row, ''] : row))
}

export function qualitySummaryCsvRows(quality) {
  if (!quality) return []
  return [
    ['水质结果来源', '模型预测', ''], ['首杯采集状态', quality.first_cup_complete ? '已取满' : '未取满', ''],
    ['首杯水体积', quality.first_cup_l, 'L'], ['目标 TDS', quality.target_tds_ppm, 'ppm'],
    ...QUALITY_TOTAL_COLUMNS.map(([key, label, unit]) => [label, quality[key], unit]),
    ...QUALITY_NUMERIC_SETTINGS.filter(([key]) => !['first_cup_l', 'target_tds_ppm'].includes(key))
      .map(([key, label, unit]) => [label, quality.settings?.[key], unit]),
  ]
}

export const asStep = value => value == null ? null : Number(Boolean(value))
