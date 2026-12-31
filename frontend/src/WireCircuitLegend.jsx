import React from 'react'

export default function WireCircuitLegend({ circuits }) {
  const groups = [...new Map([...circuits.values()].map(circuit => [circuit.id, circuit])).values()]
  if (!groups.length) return null
  return <details className="wire-circuit-legend">
    <summary>回路图例</summary>
    <ul aria-label="电路配色">
      {groups.map(({ id, label, color, dash }) => <li key={id}>
        <svg aria-hidden="true" width="46" height="10" viewBox="0 0 46 10">
          <path d="M0 5 H46" stroke={color} strokeWidth="3" strokeDasharray={dash?.join(' ')} />
        </svg>
        {label}
      </li>)}
    </ul>
  </details>
}
