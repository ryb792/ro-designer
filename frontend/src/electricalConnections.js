export function terminalUsage(edges) {
  const usage = new Map()
  for (const edge of edges) {
    if (!edge.data?.elec) continue
    for (const [nodeId, portId] of [[edge.source, edge.sourceHandle], [edge.target, edge.targetHandle]]) {
      if (!usage.has(nodeId)) usage.set(nodeId, new Map())
      const counts = usage.get(nodeId)
      counts.set(portId, (counts.get(portId) || 0) + 1)
    }
  }
  return usage
}

export function terminalLimit(port, params) {
  const specified = params?.terminal_limits?.[port.id]
  if (Number.isSafeInteger(specified) && specified > 0) return specified
  return Number.isSafeInteger(port.max_wires) && port.max_wires > 0 ? port.max_wires : null
}

export function terminalCapacityIssues(nodes, edges, items) {
  const usage = terminalUsage(edges)
  const warnings = []
  for (const node of nodes) {
    const counts = usage.get(node.id)
    if (!counts) continue
    for (const port of node.data.compDef.ports) {
      if (!port.elec) continue
      const count = counts.get(port.id) || 0
      const limit = terminalLimit(port, node.data.params)
      if (limit !== null && count > limit) {
        const name = items[node.id]?.label || node.data.compDef.name
        warnings.push({ id: node.id, kind: 'terminal-capacity',
          message: `${name} · ${port.label} 已接 ${count} 根线，允许 ${limit} 根。可加分线端子排。` })
      }
    }
  }
  return warnings
}

export function schematicWireLanes(nodes, edges) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const branches = new Map()
  const lanes = new Map()
  for (const edge of edges) {
    if (!edge.data?.elec) continue
    lanes.set(edge.id, { source: 0, target: 0 })
    for (const end of ['source', 'target']) {
      const node = byId.get(edge[end])
      const other = byId.get(edge[end === 'source' ? 'target' : 'source'])
      const portId = edge[`${end}Handle`]
      const port = node?.data.compDef.ports.find(port => port.id === portId)
      if (!port || !other) continue
      const key = JSON.stringify([node.id, portId])
      const axis = port.side === 'top' || port.side === 'bottom' ? 'x' : 'y'
      if (!branches.has(key)) branches.set(key, [])
      branches.get(key).push({ id: edge.id, end, coordinate: other.position[axis] })
    }
  }
  for (const connected of branches.values()) {
    connected.sort((a, b) => a.coordinate - b.coordinate || a.id.localeCompare(b.id))
    connected.forEach(({ id, end }, index) => { lanes.get(id)[end] = index - (connected.length - 1) / 2 })
  }
  return lanes
}
