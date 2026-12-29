import React, { useEffect, useState } from 'react'
import { CONTROL_OUTPUT_LABELS } from './electricalControl.js'
import './electricControlRules.css'

const controllerOutputs = ['o_pump', 'o_inlet', 'o_flush']
const contactTypes = new Set(['high_switch', 'low_switch', 'relay', 'programmable_relay', 'yyc_2s'])
const maxDelay = 86400

function triggerContacts({ nodes = [], placements = {}, nodeId } = {}) {
  const counts = new Map()
  return nodes.filter(node => node.id !== nodeId && contactTypes.has(node.data.compId)).map(node => {
    const type = node.data.compId
    const index = (counts.get(type) || 0) + 1
    counts.set(type, index)
    const name = placements[node.id]?.name || `${node.data.compDef.name} ${index}`
    return { id: node.id, name }
  })
}

function DelayField({ label, value, onChange }) {
  const current = String(value)
  const [text, setText] = useState(current)
  useEffect(() => { setText(current) }, [current])

  function commit(event) {
    const { valueAsNumber, validity } = event.currentTarget
    if (!validity.valid || !Number.isFinite(valueAsNumber)) setText(current)
    else if (valueAsNumber !== value) onChange(valueAsNumber)
  }

  return <label>
    动作延时（秒）
    <input type="number" value={text} min="0" max={maxDelay} step="any" aria-label={`${label}动作延时（秒）`}
      onChange={event => setText(event.target.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </label>
}

function RuleCard({ label, rule, defaultSource, triggerOptions, contacts, onChange }) {
  const source = triggerOptions.some(([value]) => value === rule?.source) ? rule.source : defaultSource
  const delay = Number.isFinite(rule?.delay_s) && rule.delay_s >= 0 && rule.delay_s <= maxDelay ? rule.delay_s : 0
  const target = rule?.component_id || ''
  const missingContact = target && !contacts.some(contact => contact.id === target)
  const useContact = source === 'contact'

  function apply(nextSource, nextDelay, nextTarget) {
    if (nextSource === defaultSource && nextDelay === 0) onChange(null)
    else onChange({ source: nextSource, delay_s: nextSource === 'off' ? 0 : nextDelay,
      ...(nextSource === 'contact' && nextTarget ? { component_id: nextTarget } : {}),
    })
  }

  return <fieldset className="electric-rule">
    <legend>{label}</legend>
    <label>
      触发条件
      <select value={source} aria-label={`${label}触发条件`}
        onChange={event => apply(event.target.value, delay, target)}>
        {triggerOptions.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
    </label>
    {useContact && <label>
      联动触点
      <select value={target} aria-label={`${label}联动触点`}
        onChange={event => apply(source, delay, event.target.value)}>
        <option value="">请选择触点</option>
        {missingContact && <option value={target}>原触点已移除</option>}
        {contacts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
      {missingContact && <span className="electric-rule-warning">请选择新的触点恢复联动。</span>}
      {!contacts.length && <span className="electric-rule-warning">请先添加压力开关或继电器作为联动元件。</span>}
    </label>}
    {source !== 'off' && <DelayField label={label} value={delay} onChange={value => apply(source, value, target)} />}
    {rule && <button type="button" aria-label={`恢复${label}默认规则`} onClick={() => onChange(null)}>恢复默认</button>}
  </fieldset>
}

export default function ElectricControlRules({ componentId, rules, context, onChange }) {
  const controller = componentId === 'controller'
  if (!controller && componentId !== 'programmable_relay') return null

  const outputs = controller ? controllerOutputs : ['contact']
  const defaultSource = controller ? 'mode' : 'input'
  const contacts = triggerContacts(context)
  const triggerOptions = [
    [defaultSource, controller ? '随电脑板动作模式' : '信号输入端通电'],
    ['contact', '开关或继电器触点闭合'],
    ['always', controller ? '电脑板通电' : '继电器通电'],
    ['off', '禁用'],
  ]

  function setRule(key, value) {
    const updated = { ...rules }
    if (value) updated[key] = value
    else delete updated[key]
    onChange(updated)
  }

  return <section className="electric-rules" aria-label="控制规则">
    <strong className="electric-rules-title">控制规则</strong>
    <p>触发条件持续满足达到延时后动作，条件消失即关闭。动态仿真按时间计时，稳态显示延时后的结果。</p>
    {controller && <p>待机时关闭全部输出。</p>}
    {outputs.map(key => <RuleCard key={key} label={CONTROL_OUTPUT_LABELS[key]} rule={rules?.[key]} defaultSource={defaultSource}
      triggerOptions={triggerOptions} contacts={contacts} onChange={value => setRule(key, value)} />)}
  </section>
}
