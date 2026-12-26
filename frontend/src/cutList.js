import { TUBE_PROFILES } from './routing3d.js'

const specFields = ['outerDiameter', 'innerDiameter', 'minBendRadius']

function routeTag(id) {
  let hash = 0xcbf29ce484222325n
  for (const character of id) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(character.codePointAt(0))) * 0x100000001b3n)
  }
  return `T-${hash.toString(36).toUpperCase().padStart(13, '0')}`
}

function endpointNames(nodes, routes) {
  const base = new Map(nodes.map(node => [node.id, node.data.compDef?.name || node.data.compId]))
  for (const { start, end } of routes) {
    for (const port of [start, end]) {
      if (port.componentLabel) base.set(port.componentId, port.componentLabel)
      else if (!base.has(port.componentId)) base.set(port.componentId, port.componentId)
    }
  }
  const counts = new Map()
  for (const label of base.values()) counts.set(label, (counts.get(label) || 0) + 1)
  const ordinals = new Map()
  return new Map(Array.from(base, ([id, label]) => {
    if (counts.get(label) === 1) return [id, label]
    let index = (ordinals.get(label) || 0) + 1
    while (counts.has(`${label} #${index}`)) index += 1
    ordinals.set(label, index)
    return [id, `${label} #${index}`]
  }))
}

export function buildCutList(nodes, routes) {
  const allRoutes = Object.values(routes || {})
  const names = endpointNames(nodes, allRoutes)
  const endpoint = port => `${names.get(port.componentId)} · ${port.label || port.id}`
  const groups = new Map()
  const rows = allRoutes.map(route => {
    const spec = Object.fromEntries(specFields.map(key => [key, route.profile?.[key]]))
    const hasLength = Number.isFinite(route.cutLength) && route.cutLength > 0
    const valid = route.valid && hasLength &&
      Object.values(spec).every(value => Number.isFinite(value) && value > 0)
    const locked = route.locked === true
    if (valid) {
      const key = JSON.stringify(spec)
      const stock = groups.get(key) || { key, ...spec, cutLength: 0, count: 0 }
      stock.cutLength += route.cutLength
      stock.count += 1
      groups.set(key, stock)
    }
    return {
      id: route.edge.id, tag: routeTag(route.edge.id),
      from: endpoint(route.start), to: endpoint(route.end),
      ...spec, valid, locked, cutLength: valid ? route.cutLength : null,
      originalCutLength: locked && !valid && hasLength ? route.cutLength : null,
    }
  })
  return {
    rows,
    groups: Array.from(groups.values()).sort((a, b) => a.outerDiameter - b.outerDiameter ||
      a.innerDiameter - b.innerDiameter || a.minBendRadius - b.minBendRadius),
    draftCount: rows.filter(row => !row.valid).length,
    lockedConflictCount: rows.filter(row => row.locked && !row.valid).length,
  }
}

export function nominalTubePrice(spec) {
  const matches = profile => specFields.every(key => spec[key] === profile[key])
  if (matches(TUBE_PROFILES.quarter)) return 1
  if (matches(TUBE_PROFILES.threeEighths)) return 2
  return null
}

function encodeCell(value) {
  const raw = String(value ?? '')
  // Excel and other spreadsheet apps may treat quoted user text as a formula.
  const dangerous = typeof value === 'string' && (/^[\t\r\n]/.test(raw) ||
    /^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]/u.test(raw))
  const safe = dangerous ? `'${raw}` : raw
  return `"${safe.replaceAll('"', '""')}"`
}

export function recordsCsv(records) {
  return `\uFEFF${records.map(record => record.map(encodeCell).join(',')).join('\r\n')}\r\n`
}

export function cutListCsv(rows) {
  const records = [
    ['管段编号', '起点', '终点', '外径 (mm)', '内径 (mm)', '最小弯曲半径 (mm)', '裁管长度 (mm)', '连接 ID'],
    ...rows.filter(row => row.valid).map(row => [
      row.tag, row.from, row.to, row.outerDiameter, row.innerDiameter, row.minBendRadius,
      row.cutLength.toFixed(1), row.id,
    ]),
  ]
  return recordsCsv(records)
}
