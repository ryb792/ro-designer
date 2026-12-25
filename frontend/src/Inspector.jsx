import React from 'react'
import { CompIcon } from './icons.jsx'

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
      <input type="number" step="any"
             value={value ?? ''}
             min={def.min} max={def.max}
             onChange={e => onChange(e.target.value === '' ? '' : parseFloat(e.target.value))} />
      {def.desc && <span className="field-desc">{def.desc}</span>}
    </label>
  )
}

export default function Inspector({ compDef, params, onChange, onDelete, onDuplicate }) {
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
      {compDef.params.map(p => (
        <Field key={p.key} def={p} value={params[p.key]}
               onChange={v => onChange(p.key, v)} />
      ))}
      {compDef.bom && (
        <div className="bom-note">
          <b>BOM：</b>{compDef.bom.item} · 约 ¥{compDef.bom.unit_price}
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
