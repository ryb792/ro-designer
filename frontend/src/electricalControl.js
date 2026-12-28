export const CONTROL_OUTPUT_LABELS = {
  o_pump: '泵输出', o_inlet: '进水阀输出', o_flush: '冲洗阀输出', contact: 'COM / NO 触点',
}

export function controlRuleEntries(states = {}) {
  return Object.entries(states).flatMap(([id, outputs]) => Object.entries(outputs).map(([output, state]) => ({
    id, output, state,
  })))
}
