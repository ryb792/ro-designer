import React, { useEffect, useRef, useState } from 'react'
import { EXPORT_FILES, REPORT_SECTIONS, REPORT_VIEWS, SCHEMATIC_VIEWS, needsViews } from './designExport.js'
import { runTimeLabel, simulationFileCount, simulationKindLabel, simulationModeLabel } from './simulationHistory.js'
import './exportDialog.css'

const update = (values, key, checked) => checked ? [...new Set([...values, key])] : values.filter(value => value !== key)
const selection = (items, checked) => items.filter(([key]) => checked.includes(key)).map(([key]) => key)

function CheckOptions({ items, selected, onChange, unavailable = [] }) {
  return <div className="export-choice-grid">
    {items.map(([key, label]) => <label key={key} className="export-choice">
      <input type="checkbox" checked={selected.includes(key)} aria-label={label}
        disabled={unavailable.includes(key)} onChange={event => onChange(update(selected, key, event.target.checked))} />
      <span>{label}{unavailable.includes(key) && <small>无可导出内容</small>}</span>
    </label>)}
  </div>
}

export default function ExportDialog({ title, simulationRuns, preferredRunId, unavailableSchematicViews, onClose, onExport, busy, error }) {
  const dialog = useRef(null)
  const hasResult = simulationRuns.length > 0
  const available = EXPORT_FILES.map(([key]) => key).filter(key => key !== 'simulation' || hasResult)
  const unavailableSections = [...(hasResult ? [] : ['simulation']),
    ...(unavailableSchematicViews.includes('combined') ? ['schematic'] : [])]
  const [files, setFiles] = useState(available)
  const [sections, setSections] = useState(() => REPORT_SECTIONS.map(([key]) => key)
    .filter(key => !unavailableSections.includes(key) && key !== 'hydraulic' && key !== 'electrical'))
  const [views, setViews] = useState(['iso'])
  const [schematicViews, setSchematicViews] = useState(['combined'])
  const [meta, setMeta] = useState({ title, author: '', revision: '', notes: '' })
  const [runIds, setRunIds] = useState(() => hasResult
    ? [simulationRuns.find(run => run.id === preferredRunId)?.id || simulationRuns[0].id] : [])
  const showSections = files.includes('pdf')
  const showViews = needsViews(files, sections)
  const showSchematicViews = showSections && sections.includes('schematic')
  const exportRuns = files.includes('simulation')
  const showRuns = exportRuns || (showSections && sections.includes('simulation'))
  const chosenRuns = simulationRuns.filter(run => runIds.includes(run.id))
  const count = files.filter(key => key !== 'views' && key !== 'simulation').length
    + (files.includes('views') ? views.length : 0) + (exportRuns ? simulationFileCount(chosenRuns) : 0)
  const needsRun = showRuns && chosenRuns.length === 0
  const valid = count > 0 && (!showSections || sections.length > 0) && (!showViews || views.length > 0)
    && (!showSchematicViews || schematicViews.length > 0) && !needsRun

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => { if (element.open) element.close() }
  }, [])

  function onSubmit(event) {
    event.preventDefault()
    if (!valid || busy) return
    onExport({
      files: selection(EXPORT_FILES, files),
      sections: selection(REPORT_SECTIONS, sections),
      views: showViews ? selection(REPORT_VIEWS, views) : [],
      schematicViews: showSchematicViews ? selection(SCHEMATIC_VIEWS, schematicViews) : [],
      runIds: showRuns ? chosenRuns.map(run => run.id) : [],
      ...meta, title: meta.title.trim() || title,
    })
  }
  return <dialog className="export-dialog" ref={dialog} aria-labelledby="export-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={onSubmit}>
      <header className="export-header">
        <div><h2 id="export-heading">导出设计资料</h2><p>选择文件、PDF 章节和要放入报告的视图。</p></div>
        <button type="button" aria-label="关闭导出窗口" onClick={onClose} disabled={busy}>×</button>
      </header>
      <div className="export-body">
        <fieldset disabled={busy} className="export-meta">
          <label className="export-title">报告及文件名称<input value={meta.title} maxLength={100}
            onChange={event => setMeta({ ...meta, title: event.target.value })} /></label>
          {showSections && <>
            <label>制图人<input value={meta.author} maxLength={60}
              onChange={event => setMeta({ ...meta, author: event.target.value })} /></label>
            <label>版本<input value={meta.revision} maxLength={32}
              onChange={event => setMeta({ ...meta, revision: event.target.value })} /></label>
          </>}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>导出文件</legend>
          <div className="export-presets">
            <button type="button" onClick={() => setFiles(available)}>全选资料</button>
            <button type="button" onClick={() => setFiles(['pdf'])}>仅 PDF</button>
          </div>
          <CheckOptions items={EXPORT_FILES} selected={files} onChange={setFiles} unavailable={hasResult ? [] : ['simulation']} />
        </fieldset>
        {showSections && <fieldset disabled={busy}>
          <legend>PDF 章节</legend>
          <CheckOptions items={REPORT_SECTIONS} selected={sections} onChange={setSections}
            unavailable={unavailableSections} />
        </fieldset>}
        {showSchematicViews && <fieldset disabled={busy}>
          <legend>原理图视图</legend>
          <CheckOptions items={SCHEMATIC_VIEWS} selected={schematicViews} onChange={setSchematicViews}
            unavailable={unavailableSchematicViews} />
          <p className="export-run-note">保留画布摆位和流向。单层图只显示该层的元件和连线，各图独立选择 A4 横版或竖版。</p>
        </fieldset>}
        {showRuns && <fieldset className="export-runs" disabled={busy}>
          <legend>选择仿真结果</legend>
          <div className="export-presets">
            <button type="button" onClick={() => setRunIds(simulationRuns.map(run => run.id))}>全选结果</button>
            <button type="button" onClick={() => setRunIds([])}>清空选择</button>
          </div>
          <div className="export-run-list">
            {simulationRuns.map(run => <label className="export-choice" key={run.id}>
              <input type="checkbox" checked={runIds.includes(run.id)} aria-label={`导出 ${run.name}`}
                onChange={event => setRunIds(update(runIds, run.id, event.target.checked))} />
              <span>{run.name}<small>{simulationKindLabel(run.kind)} · {simulationModeLabel(run.mode)} · {runTimeLabel(run.created_at)}</small></span>
            </label>)}
          </div>
          <p className="export-run-note">仿真结果文件包含稳态 JSON，以及动态时序和事件 CSV。方案 JSON 随附本次选中的结果。</p>
        </fieldset>}
        {showViews && <fieldset disabled={busy}>
          <legend>三维视图</legend>
          <CheckOptions items={REPORT_VIEWS} selected={views} onChange={setViews} />
        </fieldset>}
        {showSections && sections.includes('overview') && <label className="export-notes">交付备注
          <textarea rows={2} value={meta.notes} maxLength={600}
            onChange={event => setMeta({ ...meta, notes: event.target.value })} />
        </label>}
        {error && <p className="export-error" role="alert">{error}</p>}
      </div>
      <footer className="export-footer">
        <span>{needsRun ? '请选择要导出的仿真结果' : !valid ? '请选择要导出的文件、章节和视图'
          : count > 1 ? `${count} 个文件打包为 ZIP` : '下载单个文件'}</span>
        <div>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="cad-primary" disabled={busy || !valid}>{busy ? '正在生成资料…' : '导出所选资料'}</button>
        </div>
      </footer>
    </form>
  </dialog>
}
