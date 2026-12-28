import React, { useEffect, useState } from 'react'
import { terminalLimit } from './electricalConnections.js'

function TerminalField({ port, params, count, onChange }) {
  const configured = params?.terminal_limits?.[port.id]
  const [draft, setDraft] = useState(configured ?? '')
  const maxWires = terminalLimit(port, params)
  const exceeded = maxWires !== null && count > maxWires
  useEffect(() => { setDraft(configured ?? '') }, [configured])

  function save() {
    const value = Number(draft)
    if (draft !== '' && (!Number.isSafeInteger(value) || value < 1 || value > 99)) {
      setDraft(configured ?? '')
      return
    }
    const limits = { ...params?.terminal_limits }
    if (draft === '') delete limits[port.id]
    else limits[port.id] = value
    if (configured !== limits[port.id]) onChange('terminal_limits', limits)
  }

  return <label className="cad-field">
    <span>{port.label} · 已接 {count} 根{exceeded ? '（超出容量）' : ''}</span>
    <input type="number" min="1" max="99" step="1" aria-label={`${port.label} 最大接线数`}
      placeholder={maxWires === null ? '未指定' : String(maxWires)}
      value={draft} onChange={event => setDraft(event.target.value)} onBlur={save}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </label>
}

export default function TerminalLimits({ compDef, params, onChange, usage }) {
  const ports = compDef.ports.filter(port => port.elec)
  if (!ports.length) return null
  return <details className="cad-details">
    <summary>端子接线容量</summary>
    <p className="cad-muted">按实物设置每个端子的压线数。默认值显示在输入框中。</p>
    <div className="cad-fields">
      {ports.map(port => <TerminalField key={port.id} port={port} params={params}
        count={usage?.get(port.id) || 0} onChange={onChange} />)}
    </div>
  </details>
}
