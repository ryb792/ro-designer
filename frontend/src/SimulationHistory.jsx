import React, { useState } from 'react'
import { runTimeLabel, simulationKindLabel, simulationModeLabel } from './simulationHistory.js'

function RenameRun({ run, onRename }) {
  const [name, setName] = useState(run.name)
  const clean = name.trim()
  return <form className="simulation-rename" onSubmit={event => {
    event.preventDefault()
    if (clean) onRename(run.id, clean)
  }}>
    <input aria-label="仿真结果名称" value={name} maxLength={80} onChange={event => setName(event.target.value)} />
    <button type="submit" disabled={!clean || clean === run.name}>保存名称</button>
  </form>
}

export default function SimulationHistory({ runs, selected, onSelect, onRename }) {
  if (!runs.length) return null
  return <details className="cad-details simulation-history" open>
    <summary>仿真历史 · {runs.length} 条</summary>
    <select aria-label="查看仿真结果" value={selected?.id || ''} onChange={event => onSelect(event.target.value)}>
      <option value="">选择一条仿真结果</option>
      {runs.map(run => <option key={run.id} value={run.id}>
        {run.name} · {simulationKindLabel(run.kind)} · {simulationModeLabel(run.mode)}
      </option>)}
    </select>
    {selected && <>
      <small>{runTimeLabel(selected.created_at)}</small>
      <RenameRun key={selected.id} run={selected} onRename={onRename} />
    </>}
  </details>
}
