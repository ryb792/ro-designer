import React, { useEffect, useState } from 'react'
import { CompIcon } from './icons.jsx'
import ElectricControlRules from './ElectricControlRules.jsx'
import TerminalLimits from './TerminalLimits.jsx'
import YycTimerSettings from './YycTimerSettings.jsx'

function Field({ def, value, onChange }) {
  if (def.options) {
    // 布尔枚举特殊渲染为开关
    if (def.options.every(o => typeof o.value === 'boolean')) {
      return (
        <label className="field">
          <span className="field-label">{def.label}{def.unit && <i className="unit"> {def.unit}</i>}</span>
          <div className="seg">
            {def.options.map(o => (
              <button key={String(o.value)}
                      className={String(value) === String(o.value) ? 'on' : ''}
                      onClick={() => onChange(o.value)}>{o.label}</button>
            ))}
          </div>
        </label>
      )
    }
    return (
      <label className="field">
        <span className="field-label">{def.label}{def.unit && <i className="unit"> {def.unit}</i>}</span>
        <select value={String(value)} onChange={e => {
          const raw = e.target.value
          const opt = def.options.find(o => String(o.value) === raw)
          onChange(opt ? opt.value : raw)
        }}>
          {def.options.map(o => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
        </select>
      </label>
    )
  }
  if (typeof def.default === 'boolean') {
    return (
      <label className="field">
        <span className="field-label">{def.label}</span>
        <div className="seg">
          <button className={value ? 'on' : ''} onClick={() => onChange(true)}>开</button>
          <button className={!value ? 'on' : ''} onClick={() => onChange(false)}>关</button>
        </div>
      </label>
    )
  }
  return (
    <label className="field">
      <span className="field-label">{def.label}{def.unit && <i className="unit"> {def.unit}</i>}</span>
      <NumericParam def={def} value={value} onChange={onChange} />
      {def.desc && <span className="field-desc">{def.desc}</span>}
    </label>
  )
}

function NumericParam({ def, value, onChange }) {
  const current = value == null ? '' : String(value)
  const [text, setText] = useState(current)
  useEffect(() => { setText(current) }, [current])
  return <input type="number" step="any" value={text} min={def.min} max={def.max}
    onChange={event => setText(event.target.value)}
    onBlur={event => {
      if (def.default === null && event.target.value === '') {
        if (value != null) onChange(null)
        return
      }
      const number = event.target.valueAsNumber
      if (!event.target.validity.valid || !Number.isFinite(number)) setText(current)
      else if (number !== value) onChange(number)
    }}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
}

export function ParameterFields({ compDef, params, onChange, controlContext }) {
  const profile = params.model_ref
  return <>
    {profile?.model && <p className="cad-muted">已选型号 {profile.manufacturer} {profile.model} · {profile.version}</p>}
    {compDef.params.map(def => <Field key={def.key} def={def}
      value={params[def.key] === '' ? def.default : params[def.key] ?? def.default}
      onChange={value => onChange(def.key, value)} />)}
    <ElectricControlRules key={controlContext?.nodeId} componentId={compDef.id} rules={params.control_rules}
      context={controlContext} onChange={rules => onChange('control_rules', rules)} />
    {compDef.id === 'yyc_2s' && <YycTimerSettings key={`yyc-${controlContext?.nodeId}`} params={params} onChange={onChange} />}
    <TerminalLimits compDef={compDef} params={params} onChange={onChange} usage={controlContext?.terminalUsage} />
  </>
}

export default function Inspector({ compDef, params, onChange, onDelete, onDuplicate, controlContext }) {
  if (!compDef) {
    return (
      <div className="inspector empty">
        <p>选中画布上的元件后，这里显示参数表单。</p>
        <p className="muted">提示：元件参数默认值来自网上通用配件规格，每个参数的含义和依据见字段说明。</p>
      </div>
    )
  }
  return (
    <div className="inspector">
      <div className="insp-head">
        <CompIcon icon={compDef.icon} color={compDef._catColor} size={30} />
        <div>
          <div className="insp-name">{compDef.name}</div>
          {compDef.desc && <div className="insp-desc">{compDef.desc}</div>}
        </div>
      </div>
      <ParameterFields compDef={compDef} params={params} onChange={onChange} controlContext={controlContext} />
      {compDef.bom && (
        <div className="bom-note">
          <b>材料：</b>{compDef.bom.item}{compDef.bom.unit_price != null && ` · 约 ¥${compDef.bom.unit_price}`}
          {compDef.bom.note && <div className="muted">{compDef.bom.note}</div>}
          <div className="muted">来源：{compDef.bom.source}</div>
        </div>
      )}
      <div className="insp-actions">
        <button onClick={onDuplicate}>复制元件</button>
        <button className="danger" onClick={onDelete}>删除</button>
      </div>
    </div>
  )
}
