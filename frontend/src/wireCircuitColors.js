const roles = {
  positive: { label: '公共电源正极', color: '#8f1c05', dash: [10, 3] },
  negative: { label: '公共负极回线', color: '#151a22', dash: [4, 3] },
  pump: { label: '泵控制回路', color: '#211ed2', dash: [7, 7] },
  inlet: { label: '进水阀回路', color: '#582173', dash: [14, 8] },
  flush: { label: '冲洗阀回路', color: '#ac6706', dash: [2, 6] },
  signal: { label: '信号回路', color: '#41651a', dash: [5, 8] },
  shared: { label: '共用支路', color: '#9e2c72', dash: [12, 4] },
  mixedRail: { label: '正负极共接', color: '#8a2822', dash: [2, 3] },
  generic: { label: '接线回路' },
}
const loadRoles = new Map([
  ['pump', 'pump'],
  ['solenoid_inlet', 'inlet'],
  ['flush_kit', 'flush'],
  ['flush_valve_2way', 'flush'],
])
const controlRoles = ['pump', 'inlet', 'flush', 'signal']
const spareColors = [
  '#36550c', '#a22b76', '#193981', '#755100', '#71321f', '#3f4761',
  '#66640b', '#81194d', '#005273', '#6a2896', '#4f391b', '#8b351f',
]

function extraDash(index) {
  const on = [3, 5, 8, 11, 15][index % 5]
  const off = [4, 6, 9, 11, 13][Math.floor(index / 5) % 5]
  return [on, off]
}

function grouping() {
  const parents = new Map()
  function root(key) {
    let top = key
    while (parents.has(top)) top = parents.get(top)
    while (key !== top) {
      const next = parents.get(key)
      parents.set(key, top)
      key = next
    }
    return top
  }
  function join(a, b) {
    const first = root(a), second = root(b)
    if (first < second) parents.set(second, first)
    if (second < first) parents.set(first, second)
  }
  return { root, join }
}

const terminal = (node, port) => JSON.stringify([node, port])
const kind = node => node.data?.compId || node.data?.compDef?.id

function collectNets(nodes, wires) {
  const physical = grouping()
  for (const edge of wires) {
    physical.join(terminal(edge.source, edge.sourceHandle), terminal(edge.target, edge.targetHandle))
  }
  for (const node of nodes) {
    if (kind(node) !== 'terminal_block') continue
    for (const group of ['a', 'b']) {
      const first = terminal(node.id, `${group}1`)
      physical.join(first, terminal(node.id, `${group}2`))
      physical.join(first, terminal(node.id, `${group}3`))
    }
  }
  const nets = new Map()
  const terminals = new Set()
  for (const edge of wires) {
    const from = terminal(edge.source, edge.sourceHandle)
    const to = terminal(edge.target, edge.targetHandle)
    terminals.add(from)
    terminals.add(to)
    const id = physical.root(from)
    if (!nets.has(id)) nets.set(id, { edges: [], neighbors: new Set(), sources: new Set(), anchors: new Set() })
    nets.get(id).edges.push(edge.id)
  }
  function netAt(node, port) {
    const key = terminal(node, port)
    return terminals.has(key) ? physical.root(key) : null
  }
  return { nets, netAt }
}

function markComponents(nodes, nets, netAt) {
  function mark(node, port, field, role) {
    nets.get(netAt(node, port))?.[field].add(role)
  }
  function pair(node, first, last, role) {
    if (role) {
      mark(node, first, 'anchors', role)
      mark(node, last, 'anchors', role)
    }
    const a = netAt(node, first), b = netAt(node, last)
    if (!a || !b || a === b) return
    nets.get(a).neighbors.add(b)
    nets.get(b).neighbors.add(a)
  }
  for (const node of nodes) {
    const type = kind(node), id = node.id
    if (type === 'power') {
      mark(id, 'e_plus', 'sources', 'positive')
      mark(id, 'e_minus', 'sources', 'negative')
    } else if (type === 'controller') {
      for (const role of ['pump', 'inlet', 'flush']) pair(id, `o_${role}_p`, `o_${role}_m`, role)
    } else if (loadRoles.has(type)) {
      pair(id, 'e_plus', 'e_minus', loadRoles.get(type))
    } else if (type === 'low_switch' || type === 'high_switch') {
      pair(id, 'e1', 'e2')
    } else if (type === 'relay') {
      pair(id, 'c_plus', 'c_minus')
      pair(id, 'com', 'no')
    } else if (type === 'programmable_relay' || type === 'yyc_2s') {
      pair(id, 'i_plus', 'i_minus', 'signal')
      pair(id, 'com', 'no')
      if (type === 'yyc_2s') pair(id, 'com', 'nc')
    }
  }
}

// These groups describe the drawn harness. Switch and relay states determine
// conduction during simulation and never change a wire's displayed group.
function classifyNets(nets) {
  const direct = new Map()
  for (const [id, { sources, anchors }] of nets) {
    if (sources.size) {
      direct.set(id, sources.size === 1 ? [...sources][0] : 'mixedRail')
    } else if (anchors.size) {
      const loads = [...anchors].filter(role => role !== 'signal')
      direct.set(id, loads.length > 1 ? 'shared' : loads[0] || 'signal')
    }
  }
  const distances = new Map(controlRoles.map(role => [role, new Map()]))
  for (const [role, distance] of distances) {
    const queue = [...direct].filter(([, candidate]) => role === candidate).map(([id]) => id)
    queue.forEach(id => distance.set(id, 0))
    for (const id of queue) {
      for (const next of nets.get(id).neighbors) {
        if (direct.has(next) || distance.has(next)) continue
        distance.set(next, distance.get(id) + 1)
        queue.push(next)
      }
    }
  }
  const result = new Map(direct)
  for (const id of nets.keys()) {
    if (result.has(id)) continue
    const ranked = [...distances].filter(([, distance]) => distance.has(id))
      .map(([role, distance]) => [role, distance.get(id)]).sort((a, b) => a[1] - b[1])
    result.set(id, !ranked.length ? 'generic' : ranked[0][1] === ranked[1]?.[1] ? 'shared' : ranked[0][0])
  }
  return result
}

function circuits(nets, categories, nodes, netAt) {
  const groups = grouping()
  const railRoles = new Set(['positive', 'negative', 'mixedRail'])
  for (const [id, net] of nets) {
    const role = categories.get(id)
    if (railRoles.has(role)) continue
    for (const next of net.neighbors) if (categories.get(next) === role) groups.join(id, next)
  }
  // If both changeover throws drive the same type of load, show one purpose
  // for the throws while the common supply conductor retains its rail color.
  for (const node of nodes) {
    if (kind(node) !== 'yyc_2s') continue
    const no = netAt(node.id, 'no'), nc = netAt(node.id, 'nc')
    const role = categories.get(no)
    if (controlRoles.includes(role) && categories.get(nc) === role) groups.join(no, nc)
  }
  const entries = new Map()
  for (const [netId, net] of nets) {
    const id = groups.root(netId)
    if (!entries.has(id)) entries.set(id, { id, role: categories.get(netId), edges: [] })
    entries.get(id).edges.push(...net.edges)
  }
  return [...entries.values()]
}

function extraColor(index) {
  const hue = (index * 137) % 300
  const hueSector = (hue >= 160 ? hue + 60 : hue) / 60
  const saturation = (55 + index % 4 * 10) / 100
  const lightness = (30 + index % 6 * 2) / 100
  const amplitude = saturation * Math.min(lightness, 1 - lightness)
  const channels = [0, 8, 4].map(channel => {
    const phase = (channel + hueSector * 2) % 12
    const value = lightness - amplitude * Math.max(-1, Math.min(phase - 3, 9 - phase, 1))
    return Math.round(255 * value).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

function assignColors(groups) {
  const roleOrder = Object.keys(roles)
  groups.sort((a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const totals = new Map()
  for (const group of groups) totals.set(group.role, (totals.get(group.role) || 0) + 1)
  const assigned = new Map()
  const result = new Map()
  let spare = 0
  for (const { id, role, edges } of groups) {
    const sequence = 1 + (assigned.get(role) || 0)
    assigned.set(role, sequence)
    const style = roles[role]
    const styleColor = sequence === 1 ? style.color : null
    const index = spare
    if (!styleColor) spare++
    const color = styleColor || spareColors[index] || extraColor(index)
    const dash = styleColor ? style.dash : extraDash(index)
    const label = totals.get(role) > 1 ? `${style.label} ${sequence}` : style.label
    const circuit = { color, dash, label, id }
    for (const edge of edges) result.set(edge, circuit)
  }
  return result
}

export function wireCircuitColors(nodes, edges) {
  const wires = edges.filter(edge => edge.data?.elec)
  if (!wires.length) return new Map()
  const { nets, netAt } = collectNets(nodes, wires)
  markComponents(nodes, nets, netAt)
  return assignColors(circuits(nets, classifyNets(nets), nodes, netAt))
}
