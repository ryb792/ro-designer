import { getSmoothStepPath } from 'reactflow'
import { schematicLayout } from './schematicLayout.js'

const CLEARANCE = 20
const ORIGIN = 64
const FLUSH = new Set(['flush_kit', 'flush_valve_2way'])
const DRAIN = new Set(['drain_outlet', 'drain_saddle', 'ratio_valve', 'inline_restrictor'])
const PRESETS = [
  { columnGap: 57, rowGap: 55, drainRow: 1, tankRow: 1, flushRow: 2, electricalRow: -1 },
  { columnGap: 66, rowGap: 66, drainRow: 2, tankRow: 1, flushRow: 3, electricalRow: -1 },
  { columnGap: 57, rowGap: 60, drainRow: 1, tankRow: 2, flushRow: 2, electricalRow: 1 },
  { columnGap: 57, rowGap: 64, drainRow: 1, tankRow: 1, flushRow: 2, electricalRow: -1, wrapColumns: 9 },
]

function graphParts(nodes, edges) {
  const parts = new Map(nodes.map((node, index) => {
    const definition = node.data?.compDef || {}
    const layout = schematicLayout(definition)
    return [node.id, { node, index, kind: node.data?.compId || definition.id, ...layout,
      sockets: new Map(layout.ports.map(port => [port.id, port])) }]
  }))
  const outgoing = new Map(nodes.map(node => [node.id, []]))
  const neighbors = new Map(nodes.map(node => [node.id, []]))
  const water = [], electric = []
  for (const edge of edges) {
    const from = parts.get(edge.source), to = parts.get(edge.target)
    if (!from || !to) continue
    const first = from.sockets.get(edge.sourceHandle), last = to.sockets.get(edge.targetHandle)
    const link = { source: edge.source, target: edge.target, first, last }
    if (edge.data?.elec || first?.elec || last?.elec) {
      electric.push(link)
    } else if (link.source !== link.target) {
      water.push(link)
      outgoing.get(link.source).push(link)
      // Between two non-directional fittings, the drawing gesture does not set the water direction.
      if (first && last && (first.dir || 'any') === 'any' && (last.dir || 'any') === 'any') {
        outgoing.get(link.target).push({ source: link.target, target: link.source, first: last, last: first })
      }
      neighbors.get(link.source).push(link.target)
      neighbors.get(link.target).push(link.source)
    }
  }
  return { parts, outgoing, neighbors, water, electric }
}

function waterIslands(parts, neighbors) {
  const seen = new Set(), islands = []
  for (const [id, part] of parts) {
    if (seen.has(id) || (!part.ports.some(port => !port.elec) && !neighbors.get(id).length)) continue
    seen.add(id)
    const island = [id]
    for (const current of island) for (const next of neighbors.get(current)) {
      if (seen.has(next)) continue
      seen.add(next)
      island.push(next)
    }
    islands.push(island)
  }
  return islands.sort((a, b) => b.length - a.length)
}

// A shortest path to each reachable node is enough to choose a readable trunk
// or branch. Visiting each node once keeps flush returns and other loops finite.
function choosePath(start, graph, blocked, desired, skipFlush = false) {
  const { outgoing, parts } = graph
  if (blocked.has(start)) return []
  const queue = [{ id: start, length: 1, parent: null }]
  const seen = new Set([start])
  let best = queue[0], bestRank = desired(parts.get(start).kind)
  for (const item of queue) {
    const kind = parts.get(item.id).kind
    const rank = desired(kind)
    if (rank > bestRank || (rank === bestRank && item.length > best.length)) {
      best = item
      bestRank = rank
    }
    if (kind === 'ro_mem' || (skipFlush && FLUSH.has(kind))) continue
    for (const { target } of outgoing.get(item.id)) {
      if (seen.has(target) || blocked.has(target) || (skipFlush && FLUSH.has(parts.get(target).kind))) continue
      seen.add(target)
      queue.push({ id: target, length: item.length + 1, parent: item })
    }
  }
  const path = []
  for (let item = best; item; item = item.parent) path.push(item.id)
  return path.reverse()
}

const trunkRank = kind => kind === 'ro_mem' ? 4 : kind === 'faucet' ? 3 : kind === 'tank' ? 2 : DRAIN.has(kind) ? 1 : 0
const productRank = kind => kind === 'faucet' ? 3 : kind === 'tank' ? 2 : 0
const drainRank = kind => kind === 'drain_outlet' || kind === 'drain_saddle' ? 3 : DRAIN.has(kind) ? 2 : 0

function chooseTrunk(island, graph) {
  const feeds = island.filter(id => graph.parts.get(id).kind === 'inlet')
  const incoming = new Set(graph.water.map(link => link.target))
  const roots = island.filter(id => !incoming.has(id))
  const candidates = feeds.length ? feeds : roots.length ? roots : island.slice(0, 1)
  let best = []
  const rank = path => trunkRank(graph.parts.get(path.at(-1))?.kind)
  for (const start of candidates) {
    const path = choosePath(start, graph, new Set(), trunkRank, true)
    if (rank(path) > rank(best) || (rank(path) === rank(best) && path.length > best.length)) best = path
  }
  return best
}

function median(values) {
  if (!values.length) return 0
  const ordered = values.slice().sort((a, b) => a - b)
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2
}

function idealSlots(graph, islands, options) {
  const { parts, outgoing, electric } = graph
  const slots = new Map(), occupied = new Set(), trunks = []
  let waterRow = 0
  const key = (col, row) => `${col}:${row}`
  function place(path, col, row, direction = 1) {
    const wrap = direction > 0 ? options.wrapColumns : undefined
    for (let offset = 0; offset < path.length;) {
      if (wrap && col >= wrap - 1 && offset + 1 < path.length) {
        col = 0
        row++
      }
      const count = wrap ? Math.max(1, wrap - col) : path.length
      const segment = path.slice(offset, offset + count)
      while (segment.some((_, index) => occupied.has(key(col + index * direction, row)))) row++
      segment.forEach((id, index) => {
        const column = col + index * direction
        slots.set(id, { col: column, row })
        occupied.add(key(column, row))
      })
      offset += segment.length
      col = 0
      row++
    }
  }
  for (const island of islands) {
    const trunk = chooseTrunk(island, graph)
    place(trunk, 0, waterRow)
    trunks.push(trunk)
    const membrane = trunk.at(-1)
    if (parts.get(membrane)?.kind === 'ro_mem') {
      for (const outlet of ['perm', 'conc']) {
        const link = outgoing.get(membrane).find(edge => edge.first?.id === outlet)
        if (!link || slots.has(link.target)) continue
        const pure = outlet === 'perm'
        const path = choosePath(link.target, graph, slots, pure ? productRank : drainRank, true)
        const col = slots.get(membrane).col + Number(pure)
        place(path, col, waterRow + (pure ? 0 : options.drainRow))
      }
    }

    while (island.some(id => !slots.has(id))) {
      const link = graph.water.find(edge => slots.has(edge.source) && !slots.has(edge.target)
        && island.includes(edge.target))
      if (!link) {
        // Imported fitting directions can point toward a laid-out join. Put
        // that upstream run next to its join even when no forward seed exists.
        const upstream = graph.water.find(edge => !slots.has(edge.source) && slots.has(edge.target)
          && island.includes(edge.source))
        if (upstream) {
          const { col, row } = slots.get(upstream.target)
          place([upstream.source], col - 1, row)
        } else {
          place([island.find(id => !slots.has(id))], 0, waterRow + 1)
        }
        continue
      }
      const path = choosePath(link.target, graph, slots, trunkRank)
      const kinds = path.map(id => parts.get(id).kind)
      const source = slots.get(link.source)
      const returns = outgoing.get(path.at(-1)).find(edge => slots.has(edge.target))
      const target = returns && slots.get(returns.target)
      const isFlush = kinds.some(kind => FLUSH.has(kind))
      const isTank = kinds.includes('tank')
      const isDrain = kinds.some(kind => DRAIN.has(kind))
      const branchRow = isFlush ? options.flushRow : isTank ? options.tankRow : isDrain ? options.drainRow : 1
      const reverse = target && target.col < source.col && isFlush
      const startCol = source.col + (link.first?.side === 'bottom' || reverse ? 0 : 1)
      place(path, startCol, Math.max(waterRow + branchRow, source.row), reverse ? -1 : 1)
    }
    waterRow = Math.max(...island.map(id => slots.get(id).row)) + 1
  }

  const order = { power: 0, controller: 1, yyc_2s: 2, relay: 2, terminal_block: 3 }
  const controls = [...parts].filter(([id, part]) => !slots.has(id) && part.ports.some(port => port.elec))
  controls.sort((a, b) => (order[a[1].kind] ?? 4) - (order[b[1].kind] ?? 4) || a[1].index - b[1].index)
  const controlRow = waterRow ? (options.electricalRow < 0 ? -1 : waterRow) : 0
  const controlCols = new Set()
  for (const [id] of controls) {
    const connected = electric.flatMap(link => link.source === id ? [link.target] : link.target === id ? [link.source] : [])
    const anchored = connected.filter(other => slots.has(other)).map(other => slots.get(other).col)
    const preferred = Math.round(anchored.length ? median(anchored) : controlCols.size)
    let col = preferred
    for (let distance = 1; controlCols.has(col); distance++) {
      col = controlCols.has(preferred - distance) ? preferred + distance : preferred - distance
    }
    controlCols.add(col)
    place([id], col, controlRow)
  }
  let looseIndex = 0
  for (const [id] of parts) if (!slots.has(id)) {
    place([id], looseIndex % 5, Math.max(waterRow, controlRow + Number(controls.length > 0)) + Math.floor(looseIndex / 5))
    looseIndex++
  }
  const forward = trunks.flatMap(chain => chain.slice(1).flatMap((id, index) =>
    slots.get(id).row === slots.get(chain[index]).row ? [[chain[index], id]] : []))
  return { slots, forward }
}

function rectAt(part, position) {
  return { ...position, width: part.width, height: part.height }
}

function intersects(first, second, gap = 0) {
  return first.x < second.x + second.width + gap && second.x < first.x + first.width + gap
    && first.y < second.y + second.height + gap && second.y < first.y + first.height + gap
}

function placeAroundPins(graph, slots, pinnedIds, options) {
  const parts = [...graph.parts.entries()]
  const stepX = Math.max(...parts.map(([, part]) => part.width)) + options.columnGap
  const stepY = Math.max(...parts.map(([, part]) => part.height)) + options.rowGap
  const left = Math.min(...[...slots.values()].map(slot => slot.col))
  const top = Math.min(...[...slots.values()].map(slot => slot.row))
  const pins = parts.filter(([id, part]) => pinnedIds.has(id) && Number.isFinite(part.node.position?.x)
    && Number.isFinite(part.node.position?.y))
  const ideal = (id) => ({ x: ORIGIN + (slots.get(id).col - left) * stepX, y: ORIGIN + (slots.get(id).row - top) * stepY })
  const shift = { x: median(pins.map(([id, p]) => p.node.position.x - ideal(id).x)),
    y: median(pins.map(([id, p]) => p.node.position.y - ideal(id).y)) }
  const positioned = new Map(pins.map(([id, part]) => [id, part.node.position]))
  const occupied = pins.map(([, part]) => rectAt(part, part.node.position))
  for (const [id, part] of parts.slice().sort((a, b) => slots.get(a[0]).row - slots.get(b[0]).row
    || slots.get(a[0]).col - slots.get(b[0]).col)) {
    if (positioned.has(id)) continue
    const target = ideal(id)
    target.x += shift.x
    target.y += shift.y
    let position = target
    const free = point => occupied.every(box => !intersects(rectAt(part, point), box, CLEARANCE))
    for (let ring = 1; !free(position); ring++) {
      const y = ring * stepY, x = ring * stepX
      const candidates = [[0, y], [0, -y], [x, 0], [-x, 0], [x, y], [-x, y], [x, -y], [-x, -y]]
      position = candidates.map(([dx, dy]) => ({ x: target.x + dx, y: target.y + dy })).find(free) || target
    }
    positioned.set(id, position)
    occupied.push(rectAt(part, position))
  }
  return positioned
}

function anchor(rect, port) {
  if (port.side === 'left' || port.side === 'right') {
    return [rect.x + (port.side === 'right' ? rect.width + 6.5 : -6.5), rect.y + port.anchor]
  }
  return [rect.x + port.anchor, rect.y + (port.side === 'top' ? -6.5 : rect.height + 6.5)]
}

function waterLines(first, last, link) {
  if (!link.first || !link.last) return []
  const [sourceX, sourceY] = anchor(first, link.first)
  const [targetX, targetY] = anchor(last, link.last)
  const [path] = getSmoothStepPath({ sourceX, sourceY, sourcePosition: link.first.side,
    targetX, targetY, targetPosition: link.last.side, offset: 16, borderRadius: 0 })
  const numbers = path.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number)
  const lines = []
  for (let i = 2; i < numbers.length; i += 2) {
    const a = numbers.slice(i - 2, i), b = numbers.slice(i, i + 2)
    const axis = a[0] === b[0] ? 1 : a[1] === b[1] ? 0 : -1
    if (axis >= 0 && a[axis] !== b[axis]) lines.push({ axis, fixed: a[1 - axis],
      min: Math.min(a[axis], b[axis]), max: Math.max(a[axis], b[axis]) })
  }
  return lines
}

function touchesCard(line, box) {
  const parallel = line.axis === 0 ? box.x : box.y
  const along = line.axis === 0 ? box.width : box.height
  const cross = line.axis === 0 ? box.y : box.x
  const across = line.axis === 0 ? box.height : box.width
  return line.fixed > cross && line.fixed < cross + across && line.max > parallel && line.min < parallel + along
}

function scoreLayout(graph, positioned, forward) {
  const boxes = new Map([...graph.parts].map(([id, part]) => [id, rectAt(part, positioned.get(id))]))
  const cards = [...boxes.values()]
  const metrics = { overlaps: 0, crossings: 0, blocked: 0, length: 0,
    width: Math.round(Math.max(...cards.map(box => box.x + box.width)) - Math.min(...cards.map(box => box.x))),
    height: Math.round(Math.max(...cards.map(box => box.y + box.height)) - Math.min(...cards.map(box => box.y))) }
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    if (intersects(cards[i], cards[j])) metrics.overlaps++
  }
  const earlier = []
  for (const link of graph.water) {
    const runs = waterLines(boxes.get(link.source), boxes.get(link.target), link)
    if ([...boxes].some(([id, box]) => id !== link.source && id !== link.target
      && runs.some(run => touchesCard(run, box)))) metrics.blocked++
    for (const run of runs) {
      metrics.length += run.max - run.min
      for (const prior of earlier) {
        if (prior.axis !== run.axis && prior.fixed > run.min && prior.fixed < run.max
          && run.fixed > prior.min && run.fixed < prior.max) metrics.crossings++
      }
    }
    earlier.push(...runs)
  }
  metrics.length = Math.round(metrics.length)
  const backwards = forward.filter(([from, to]) => boxes.get(to).x <= boxes.get(from).x).length
  const wireLength = graph.electric.reduce((sum, link) => {
    const from = boxes.get(link.source), to = boxes.get(link.target)
    return sum + Math.abs(from.x - to.x) + Math.abs(from.y - to.y)
  }, 0)
  // A long single band leaves small labels on the fitted canvas. Prefer a
  // folded candidate only when its routing remains comparably readable.
  const shapePenalty = Math.max(0, metrics.width - Math.max(1800, metrics.height * 2.25)) * 1.5
  const score = [metrics.overlaps, backwards, metrics.blocked, metrics.crossings,
    metrics.length + wireLength * 0.18 + (metrics.width + metrics.height) * 0.45 + shapePenalty]
  return { score, metrics }
}

function comesFirst(candidate, current) {
  const difference = candidate.findIndex((value, index) => value !== current[index])
  return difference >= 0 && candidate[difference] < current[difference]
}

export function planSchematicLayout(nodes, edges, pinnedIds = new Set()) {
  if (!nodes.length) return { nodes, metrics: { overlaps: 0, crossings: 0, length: 0, blocked: 0, width: 0, height: 0 } }
  const graph = graphParts(nodes, edges)
  const islands = waterIslands(graph.parts, graph.neighbors)
  const pins = new Set(pinnedIds)
  let choice = null
  for (const options of PRESETS) {
    const { slots, forward } = idealSlots(graph, islands, options)
    const positioned = placeAroundPins(graph, slots, pins, options)
    const { score, metrics } = scoreLayout(graph, positioned, forward)
    if (!choice || comesFirst(score, choice.score)) choice = { score, metrics, positioned }
  }
  return { nodes: nodes.map(node => {
    const position = choice.positioned.get(node.id)
    return position.x === node.position?.x && position.y === node.position?.y ? node : { ...node, position }
  }), metrics: choice.metrics }
}
