import React, { useEffect, useMemo, useRef, useState } from 'react'
import { buildAssembly, lockedAssemblyComponentIds } from './assembly.js'
import AssemblyViewport from './AssemblyViewport.jsx'
import { AssemblyChecks } from './AssemblyPanel.jsx'
import WorkbenchDialog from './WorkbenchDialog.jsx'
import './autoAssembly.css'

const noEdit = () => {}

function assemblyWithPins(assembly, pins, locked) {
  const placements = Object.fromEntries(Object.entries(assembly.placements).map(([id, placement]) => {
    if (locked.has(id)) return [id, placement]
    const { pinned, ...position } = placement
    return [id, pins.has(id) ? { ...position, pinned: true } : position]
  }))
  return { ...assembly, placements }
}

function PackageMetrics({ metrics }) {
  const fields = [
    ['通过布管', `${metrics.validRoutes} / ${metrics.totalRoutes}`],
    ['碰撞或越界', metrics.collisionCount], ['拆装空间问题', metrics.clearanceCount],
    ['固定元件', metrics.fixed], ['锁定水管', metrics.lockedRoutes],
    ['已通过管段总长', `${(metrics.cutLengthMm / 1000).toFixed(2)} m`],
  ]
  return <dl className="auto-assembly-metrics">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

export default function AutoAssemblyDialog({ project, scene, onClose, onApply }) {
  const { assembly, nodes, edges } = project
  const locked = useMemo(() => lockedAssemblyComponentIds(edges, assembly), [edges, assembly])
  const [pins, setPins] = useState(() => new Set(nodes.filter(node => assembly.placements[node.id]?.pinned).map(node => node.id)))
  const [rerouteEdited, setRerouteEdited] = useState(false)
  const [preview, setPreview] = useState(null)
  const [previewOptions, setPreviewOptions] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState(null)
  const [view, setView] = useState({ preset: 'iso' })
  const [showWires, setShowWires] = useState(false)
  const active = useRef(null)

  function endSearch() {
    active.current?.terminate()
    active.current = null
  }

  function calculate() {
    endSearch()
    setBusy(true)
    setError('')
    setPreview(null)
    setSelection(null)
    try {
      const worker = new Worker(new URL('./autoPlacement.worker.js', import.meta.url), { type: 'module' })
      active.current = worker
      worker.onmessage = ({ data }) => {
        if (active.current !== worker) return
        endSearch()
        setBusy(false)
        if (data.error) setError(data.error)
        else {
          setPreview(data.result)
          setPreviewOptions({ pins, rerouteEdited })
          setView({ preset: 'iso' })
        }
      }
      worker.onerror = () => {
        if (active.current !== worker) return
        endSearch()
        setBusy(false)
        setError('无法运行自动排布。请重试。')
      }
      worker.postMessage({ nodes, edges, assembly: assemblyWithPins(assembly, pins, locked), fixedIds: [...pins],
        keepManualWaypoints: !rerouteEdited })
    } catch (reason) {
      endSearch()
      setBusy(false)
      setError(reason.message)
    }
  }

  useEffect(() => {
    calculate()
    return endSearch
  }, [])

  const previewScene = useMemo(() => preview ? buildAssembly(nodes, edges, preview.assembly) : null, [preview, nodes, edges])
  const currentScene = previewScene || scene
  const stale = Boolean(preview) && (pins !== previewOptions?.pins || rerouteEdited !== previewOptions?.rerouteEdited)
  const hasEditedTubes = Object.values(assembly.tubes).some(tube => !tube?.lock && tube?.waypoints?.length)
  const hasChanges = Boolean(preview) && JSON.stringify(preview.assembly) !== JSON.stringify(assembly)
  const counts = preview?.metrics
  return <WorkbenchDialog title="自动三维排布" onClose={onClose} className="auto-assembly-dialog">
    <div className="auto-assembly-body">
      <section className="auto-assembly-viewport" aria-label="自动排布预览">
        <div className="auto-assembly-toolbar">
          <strong>{previewScene ? '候选排布' : '当前装配'}</strong>
          <span>柜内 {assembly.cabinet.width} × {assembly.cabinet.height} × {assembly.cabinet.depth} mm</span>
        </div>
        <AssemblyViewport scene={currentScene} cabinet={assembly.cabinet} selection={selection} mode="select"
          firstPort={null} workPoint={null} showWires={showWires} showFlow={true} view={view} onView={preset => setView({ preset })}
          onSelect={setSelection} onPort={noEdit} onAdd={noEdit} onTransform={noEdit} onWaypointMove={noEdit} />
      </section>
      <aside className="auto-assembly-inspection">
        <p className="cad-muted">先留换芯、换膜和拆装空间，再缩短通过校验的管路。水口兼容、碰撞和每根管的最小弯曲半径同时校验。</p>
        <details className="cad-details auto-assembly-pins">
          <summary>固定元件 · {new Set([...pins, ...locked]).size}</summary>
          <div className="auto-assembly-pin-list">
            {nodes.map((node, index) => <label key={node.id}>
              <input type="checkbox" disabled={busy || locked.has(node.id)} checked={locked.has(node.id) || pins.has(node.id)}
                aria-label={`固定 ${scene.byId[node.id]?.label || node.data.compDef.name} ${index + 1}`}
                onChange={event => setPins(current => {
                  const next = new Set(current)
                  if (event.target.checked) next.add(node.id)
                  else next.delete(node.id)
                  return next
                })} />
              <span>{scene.byId[node.id]?.label || node.data.compDef.name}</span>
              {locked.has(node.id) && <small>锁管端点</small>}
            </label>)}
          </div>
        </details>
        {hasEditedTubes && <label className="cad-option cad-mount">
          <input type="checkbox" checked={rerouteEdited} disabled={busy}
            onChange={event => setRerouteEdited(event.target.checked)} />重新布置未锁定的手动管路
        </label>}
        {busy && <p role="status" className="cad-muted">正在寻找摆位并检查管路…</p>}
        {error && <p role="alert" className="auto-assembly-note">{error}</p>}
        {stale && <p role="status" className="auto-assembly-note">排布设置已更新，重新排布后可应用。</p>}
        {preview && <>
          <PackageMetrics metrics={counts} />
          {!hasChanges && !stale && <p className="cad-muted">本次搜索保留当前排布。</p>}
          {!counts.feasible && <p className="auto-assembly-note" role="status">还有几何问题待处理，可查看详情并手动调整草案。</p>}
          <AssemblyChecks scene={previewScene} showBend
            onLocate={id => {
              const kind = previewScene.byId[id] ? 'component' : previewScene.routes[id] ? 'tube' : 'wire'
              if (kind === 'wire') setShowWires(true)
              setSelection({ kind, id })
            }} />
        </>}
      </aside>
    </div>
    <footer className="auto-assembly-actions">
      <div>{busy ? <button type="button" onClick={() => { endSearch(); setBusy(false) }}>停止计算</button>
        : <button type="button" onClick={calculate}>重新排布</button>}</div>
      <div>
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="cad-primary" disabled={busy || stale || !hasChanges}
          onClick={() => {
            try { onApply(preview.assembly) } catch (reason) { setError(reason.message) }
          }}>{counts && !counts.feasible ? '应用为草案' : '应用排布'}</button>
      </div>
    </footer>
  </WorkbenchDialog>
}
