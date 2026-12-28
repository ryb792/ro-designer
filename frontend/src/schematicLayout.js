const SIDES = ['left', 'right', 'top', 'bottom']
const CARD_WIDTH = 146
const ROW_HEIGHT = 23
const NODE_GAP = 20

export function schematicLayout(definition) {
  const groups = Object.fromEntries(SIDES.map(side => [side, []]))
  for (const port of definition.ports || []) (groups[port.side] || groups.right).push(port)
  const headerTop = groups.top.length ? 26 : 9
  const railsTop = headerTop + 37
  const railRows = Math.max(groups.left.length, groups.right.length, 1)
  const footerTop = railsTop + railRows * ROW_HEIGHT
  const height = footerTop + 22 + (groups.bottom.length ? 19 : 0)
  const ports = SIDES.flatMap(side => groups[side].map((port, index, group) => {
    const vertical = side === 'left' || side === 'right'
    const anchor = vertical
      ? railsTop + ROW_HEIGHT * (index + (railRows - group.length + 1) / 2)
      : CARD_WIDTH * (index + 1) / (group.length + 1)
    return { ...port, side, anchor }
  }))
  return { width: CARD_WIDTH, height, headerTop, footerTop, ports }
}

const origin = { x: 105, y: 105 }
const stepX = CARD_WIDTH + 34
const stepY = 175

function bounds(node) {
  return { ...node.position, ...schematicLayout(node.data.compDef) }
}

function tooClose(first, second) {
  return first.x < second.x + second.width + NODE_GAP && second.x < first.x + first.width + NODE_GAP
    && first.y < second.y + second.height + NODE_GAP && second.y < first.y + first.height + NODE_GAP
}

function freePosition(occupied, size, start) {
  for (let index = 0; ; index++) {
    const x = start.x + index % 4 * stepX
    const y = start.y + Math.floor(index / 4) * stepY
    if (occupied.every(other => !tooClose({ ...size, x, y }, other))) return { x, y }
  }
}

export function suggestSchematicPosition(nodes, definition, start = origin) {
  return freePosition(nodes.map(bounds), schematicLayout(definition), start)
}

export function separateSchematicNodes(nodes) {
  const occupied = []
  const reserved = []
  for (const node of nodes) {
    const rect = bounds(node)
    if (occupied.every(other => !tooClose(rect, other))) {
      occupied.push(rect)
      reserved.push(node)
    }
  }
  const alreadyPlaced = new Set(reserved)
  let changed = false
  const arranged = nodes.map(node => {
    if (alreadyPlaced.has(node)) return node
    const rect = bounds(node)
    const start = { x: rect.x, y: rect.y }
    const position = freePosition(occupied, rect, start)
    occupied.push({ ...rect, ...position })
    changed = true
    return { ...node, position }
  })
  return changed ? arranged : nodes
}
