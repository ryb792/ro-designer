import React from 'react'
import { buildCutList, cutListCsv, nominalTubePrice } from './cutList.js'
import './bom.css'

function downloadCutList(rows) {
  const url = URL.createObjectURL(new Blob([cutListCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'RO-裁管清单.csv'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const profileText = spec => [spec.outerDiameter, spec.innerDiameter, spec.minBendRadius].every(Number.isFinite)
  ? `外径 ${spec.outerDiameter} · 内径 ${spec.innerDiameter} · 最小弯曲半径 ${spec.minBendRadius} mm`
  : '管材规格待复核'
const tubeName = diameter => {
  const nominal = diameter === 6.35 ? ' 2分' : diameter === 9.525 ? ' 3分' : ''
  return `PE管${nominal} · Ø${diameter} mm`
}

function CutList({ rows, draftCount, lockedConflictCount, onLocate }) {
  const validCount = rows.length - draftCount
  const unlockedDrafts = draftCount - lockedConflictCount
  const lockedReady = rows.filter(row => row.locked && row.valid).length
  return <section className="bom-cut-list">
    <div className="cad-section-title">
      <h2>裁管清单</h2>
      <button type="button" disabled={!validCount} onClick={() => downloadCutList(rows)}>导出 CSV</button>
    </div>
    <p className="cad-muted">
      {validCount} 段已校验{lockedReady > 0 && `（${lockedReady} 段已锁定）`}
      {unlockedDrafts > 0 && ` · ${unlockedDrafts} 段草稿`}
      {lockedConflictCount > 0 && ` · ${lockedConflictCount} 段锁定待复核`}
    </p>
    {draftCount > 0 && <p className="cad-muted">裁管导出和材料汇总仅计入已校验的管段。</p>}
    {rows.length === 0
      ? <p className="cad-muted">在三维工作台接管后生成清单。</p>
      : <details className="bom-cut-details" open={rows.length <= 5 || lockedConflictCount > 0}>
        <summary>逐段尺寸和端口</summary>
        <ol>
          {rows.map(row => <li key={row.id}>
            <div>
              {onLocate
                ? <button type="button" aria-label={`定位管段 ${row.tag}`} title="在装配中定位" onClick={() => onLocate(row.id)}>{row.tag}</button>
                : <span>{row.tag}</span>}
              <strong className={row.locked ? 'bom-cut-locked' : undefined}>
                {row.valid
                  ? `${row.cutLength.toFixed(1)} mm${row.locked ? ' · 已锁定' : ''}`
                  : row.locked ? '锁定待复核' : '待校验'}
              </strong>
            </div>
            <span>{row.from} → {row.to}</span>
            <small>{profileText(row)}</small>
            {row.originalCutLength !== null && <small className="bom-cut-locked">
              原裁切 {row.originalCutLength.toFixed(1)} mm，仅供复核
            </small>}
          </li>)}
        </ol>
      </details>}
    {validCount > 0 && <p className="cad-muted">裁管长度包含两端插入量。</p>}
  </section>
}

export function partsList(nodes, lib, tubeGroups) {
  const definitions = new Map(lib.components.map(component => [component.id, component]))
  const quantities = new Map()
  const straightLengths = new Map()
  for (const { data } of nodes) {
    const profile = data.params.model_ref
    const key = profile?.model ? JSON.stringify([data.compId, profile.id, profile.model, profile.version]) : data.compId
    if (data.compId === 'pipe') {
      const size = data.params.size === '3分' ? '3分' : '2分'
      const length = Math.max(0, Number(data.params.length_m) || 0)
      const tubeKey = key === 'pipe' ? size : `${key}-${size}`
      const previous = straightLengths.get(tubeKey)
      if (Number.isFinite(length)) straightLengths.set(tubeKey, { size, profile, length: (previous?.length || 0) + length })
    } else {
      const previous = quantities.get(key)
      quantities.set(key, { type: data.compId, quantity: (previous?.quantity || 0) + 1, profile })
    }
  }
  const parts = []
  for (const [id, { type, quantity, profile }] of quantities) {
    const bom = definitions.get(type)?.bom
    if (!bom) continue
    const price = profile?.model ? null : bom.unit_price ?? null
    const item = profile?.model ? [profile.manufacturer, profile.model].filter(Boolean).join(' ') : bom.item
    parts.push({ id, item, quantity, unit: '个', price,
      total: price == null ? null : quantity * price, source: profile?.source || bom.source,
      note: profile?.model ? [definitions.get(type)?.name, profile.version].filter(Boolean).join(' · ') : bom.note })
  }
  for (const group of tubeGroups) {
    const length = group.cutLength / 1000
    const price = nominalTubePrice(group)
    parts.push({ id: group.key, item: tubeName(group.outerDiameter),
      quantity: length.toFixed(3), unit: 'm', price, total: price == null ? null : Math.ceil(length) * price,
      note: profileText(group), source: price == null ? '暂无价格' : '预算按整米向上取整' })
  }
  for (const [id, { size, profile, length }] of straightLengths) {
    if (!length) continue
    if (profile?.model) {
      parts.push({ id, item: [profile.manufacturer, profile.model].filter(Boolean).join(' '),
        quantity: length.toFixed(3), unit: 'm', price: null, total: null,
        source: profile.source, note: `PE 直管 ${size} · ${profile.version}` })
      continue
    }
    const price = size === '2分' ? 1 : 2
    parts.push({ id, item: `PE 直管 ${size}`, quantity: length.toFixed(3), unit: 'm',
      price, total: Math.ceil(length) * price, source: '单独添加的直管 · 预算按整米向上取整' })
  }
  return parts
}

export default function Bom({ nodes, lib, routes, onLocate }) {
  const cutList = buildCutList(nodes, routes)
  const rows = partsList(nodes, lib, cutList.groups)
  const total = rows.reduce((sum, row) => sum + (row.total || 0), 0)

  return <div className="bom">
    {routes && <CutList {...cutList} onLocate={onLocate} />}
    <div className="cad-section-title"><h2>材料汇总</h2></div>
    {rows.length === 0 ? <p className="cad-muted">画布上还没有可统计的材料。</p> : <>
      <table className="tbl">
        <thead><tr><th>配件</th><th>数量</th><th>单价¥</th><th>小计¥</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <td>
            {row.item}
            {row.note && <div className="muted small">{row.note}</div>}
            {row.source && <div className="muted small">{row.source}</div>}
          </td>
          <td>{row.quantity}{row.unit}</td>
          <td>{row.price ?? '—'}</td>
          <td>{row.total ?? '—'}</td>
        </tr>)}</tbody>
        <tfoot><tr><td colSpan="3"><b>已定价材料小计</b></td><td><b>¥{total.toFixed(2)}</b></td></tr></tfoot>
      </table>
      <p className="muted small">配件价格为通用行情参考，管材按相同规格汇总。</p>
    </>}
  </div>
}
