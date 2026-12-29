export const CONTROL_OUTPUT_LABELS = {
  o_pump: '泵输出', o_inlet: '进水阀输出', o_flush: '冲洗阀输出', contact: 'COM / NO 触点',
}

export const ELECTRICAL_FIELDS = [
  { key: 'powered', label: '供电', states: ['断电', '通电'] },
  { key: 'signal', label: 'IN 信号', states: ['无效', '有效'] },
  { key: 'coil', label: '线圈', states: ['断电', '通电'] },
  { key: 'contact', label: '触点' },
  ...['o_pump', 'o_inlet', 'o_flush'].map(key => ({ key, label: CONTROL_OUTPUT_LABELS[key], states: ['关闭', '开启'] })),
]

export const RELAY_CONTACT_TEXT = { no: 'COM → NO', nc: 'COM → NC', open: 'COM 与 NO 断开' }

export function electricalFieldValue(device, key) {
  return device?.outputs?.[key] ?? device?.[key]
}

export function electricalColumns(samples) {
  const known = new Map()
  for (const sample of samples) for (const [id, device] of Object.entries(sample.electrical_status || {})) {
    if (!known.has(id)) known.set(id, new Set())
    for (const { key } of ELECTRICAL_FIELDS) if (electricalFieldValue(device, key) != null) known.get(id).add(key)
  }
  return [...known.keys()].sort().flatMap(id => ELECTRICAL_FIELDS.filter(({ key }) => known.get(id).has(key))
    .map(field => ({ id, ...field })))
}

export function controlRuleEntries(states = {}) {
  return Object.entries(states).flatMap(([id, outputs]) => Object.entries(outputs).map(([output, state]) => ({
    id, output, state,
  })))
}
