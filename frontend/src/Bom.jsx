import React from 'react'

// 按画布元件聚合 BOM。pipe 按总米数（2分 1元/m、3分 2元/m），其余按件数。
export default function Bom({ nodes, lib }) {
  const defs = Object.fromEntries(lib.components.map(c => [c.id, c]))
  const count = {}
  const pipeLen = { '2分': 0, '3分': 0 }
  nodes.forEach(n => {
    const cid = n.data.compId
    if (cid === 'pipe') {
      pipeLen[n.data.params.size || '2分'] += parseFloat(n.data.params.length_m || 0)
    } else {
      count[cid] = (count[cid] || 0) + 1
    }
  })

  const rows = []
  Object.entries(count).forEach(([cid, qty]) => {
    const def = defs[cid]
    if (!def?.bom) return
    rows.push({
      item: def.bom.item, qty, unit: '个',
      price: def.bom.unit_price, total: qty * def.bom.unit_price,
      source: def.bom.source, note: def.bom.note,
    })
  })
  Object.entries(pipeLen).forEach(([size, len]) => {
    if (len <= 0) return
    const unitPrice = size === '2分' ? 1 : 2
    rows.push({
      item: `PE管 ${size}`, qty: len.toFixed(1), unit: 'm',
      price: unitPrice, total: Math.ceil(len) * unitPrice,
      source: 'smzdm 250元DIY（2分1元/m、3分2元/m，CCK）2026-12',
      note: '按整米向上取整计价',
    })
  })

  const total = rows.reduce((a, r) => a + r.total, 0)
  if (!rows.length) {
    return <div className="bom empty"><p>画布上还没有元件。</p></div>
  }
  return (
    <div className="bom">
      <table className="tbl">
        <thead><tr><th>配件</th><th>数量</th><th>单价¥</th><th>小计¥</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>
                {r.item}
                {r.note && <div className="muted small">{r.note}</div>}
                <div className="muted small">{r.source}</div>
              </td>
              <td>{r.qty}{r.unit}</td>
              <td>{r.price}</td>
              <td>{r.total}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan="3"><b>合计（预算参考）</b></td><td><b>¥{total}</b></td></tr></tfoot>
      </table>
      <div className="muted small">
        价格为 2026-12 查询的通用配件行情（什么值得买 DIY 教程 / 京东选购指南），仅作预算参考，不含运费与工具（扳手/切管器等约 10~20 元）。
      </div>
    </div>
  )
}
