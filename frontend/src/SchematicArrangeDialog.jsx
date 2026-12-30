import React, { useEffect, useMemo, useState } from 'react'
import { ReactFlowProvider } from 'reactflow'
import Canvas from './Canvas.jsx'
import WorkbenchDialog from './WorkbenchDialog.jsx'
import { planSchematicLayout } from './schematicAutoLayout.js'
import { terminalUsage } from './electricalConnections.js'
import './schematicArrange.css'

const noEdit = () => {}

export default function SchematicArrangeDialog({ project, onClose, onApply }) {
  const { nodes, edges } = project
  const [pins, setPins] = useState(() => new Set(nodes.filter(node => node.schematicPinned).map(node => node.id)))
  const [comparison, setComparison] = useState('candidate')
  const [fitCount, setFitCount] = useState(0)
  const [showWater, setShowWater] = useState(true)
  const [showElectrical, setShowElectrical] = useState(true)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const candidate = useMemo(() => planSchematicLayout(nodes, edges, pins), [nodes, edges, pins])
  const previewNodes = useMemo(() => (comparison === 'candidate' ? candidate.nodes : nodes).map(node => ({
    ...node, selected: false, draggable: false, connectable: false, selectable: false,
    className: pins.has(node.id) ? 'schematic-arrange-pinned' : '',
  })), [candidate, comparison, nodes, pins])
  const previewEdges = useMemo(() => edges.map(edge => ({ ...edge, selected: false, selectable: false })), [edges])
  const terminalCounts = useMemo(() => terminalUsage(edges), [edges])
  const entries = nodes.map((node, index) => ({ node, name: node.data.compDef.name, code: `C${String(index + 1).padStart(2, '0')}` }))
  const search = query.trim().toLowerCase()
  const visible = entries.filter(({ code, name }) => `${code} ${name}`.toLowerCase().includes(search))
  const hasChanges = candidate.nodes.some((node, index) => node.position.x !== nodes[index].position.x ||
    node.position.y !== nodes[index].position.y || pins.has(node.id) !== Boolean(nodes[index].schematicPinned))

  useEffect(() => { setFitCount(count => count + 1) }, [comparison, candidate])

  function togglePin(id, checked) {
    setPins(previous => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
    setError('')
  }

  return <WorkbenchDialog title="整理原理图" onClose={onClose} className="schematic-arrange-dialog">
    <div className="schematic-arrange-body">
      <section className="schematic-arrange-preview" aria-label="原理图排布预览">
        <div className="schematic-arrange-toolbar">
          <div className="cad-tools" aria-label="对照排布">
            {[['original', '当前排布'], ['candidate', '整理后']].map(([key, label]) => <button type="button" key={key}
              className={comparison === key ? 'active' : ''} aria-pressed={comparison === key}
              onClick={() => setComparison(key)}>{label}</button>)}
          </div>
          <div className="cad-line-layers" role="group" aria-label="预览图层">
            <label className="cad-option schematic-key"><input type="checkbox" checked={showWater}
              onChange={event => setShowWater(event.target.checked)} /><i aria-hidden="true" />水路</label>
            <label className="cad-option schematic-key electrical"><input type="checkbox" checked={showElectrical}
              onChange={event => setShowElectrical(event.target.checked)} /><i aria-hidden="true" />电路</label>
          </div>
        </div>
        <div className="schematic-arrange-canvas">
          <ReactFlowProvider><Canvas nodes={previewNodes} edges={previewEdges} setNodes={noEdit} setEdges={noEdit}
            onDrop={noEdit} onConnect={noEdit} onSelect={noEdit} terminalCounts={terminalCounts}
            arrangeCount={fitCount} showWater={showWater} showElectrical={showElectrical} />
          </ReactFlowProvider>
        </div>
      </section>
      <aside className="schematic-arrange-options">
        <p>先排进水制水主路和纯水、排水分支，再缩短绕线与多余间距。</p>
        <h3>固定元件 <small>{pins.size} 个</small></h3>
        <p>勾选后保留当前坐标。应用时随方案保存固定设置。</p>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label="搜索要固定的元件"
          placeholder="按名称或编号搜索" />
        <div className="schematic-arrange-pins">
          {visible.map(({ node, name, code }) => <label key={node.id}>
            <input type="checkbox" checked={pins.has(node.id)} aria-label={`固定 ${code} ${name}`}
              onChange={event => togglePin(node.id, event.target.checked)} />
            <span>{name}</span><small>{code}</small>
          </label>)}
          {!visible.length && <p role="status">没有匹配的元件。</p>}
        </div>
        {candidate.metrics.overlaps > 0 && <p className="schematic-arrange-warning" role="status">
          预览仍有元件重叠，可调整固定选择后再应用。
        </p>}
        {error && <p className="export-error" role="alert">{error}</p>}
      </aside>
    </div>
    <footer className="export-footer">
      <span>{hasChanges ? '应用后可撤销本次整理' : '当前排布可直接保留'}</span>
      <div>
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="cad-primary" disabled={!hasChanges} onClick={() => {
          try { onApply(candidate.nodes, pins) } catch (reason) { setError(reason.message) }
        }}>应用整理</button>
      </div>
    </footer>
  </WorkbenchDialog>
}
