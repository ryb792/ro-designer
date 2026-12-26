import React, { useEffect, useRef, useState } from 'react'
import { EXPORT_FILES, REPORT_SECTIONS, REPORT_VIEWS, needsViews } from './designExport.js'
import './exportDialog.css'

const update = (values, key, checked) => checked ? [...new Set([...values, key])] : values.filter(value => value !== key)
const selection = (items, checked) => items.filter(([key]) => checked.includes(key)).map(([key]) => key)

function CheckOptions({ items, selected, onChange, unavailable = [] }) {
  return <div className="export-choice-grid">
    {items.map(([key, label]) => <label key={key} className="export-choice">
      <input type="checkbox" checked={selected.includes(key)} aria-label={label}
        disabled={unavailable.includes(key)} onChange={event => onChange(update(selected, key, event.target.checked))} />
      <span>{label}{unavailable.includes(key) && <small>尚无结果</small>}</span>
    </label>)}
  </div>
}

export default function ExportDialog({ title, hasResult, onClose, onExport, busy, error }) {
  const dialog = useRef(null)
  const available = EXPORT_FILES.map(([key]) => key).filter(key => key !== 'simulation' || hasResult)
  const [files, setFiles] = useState(available)
  const [sections, setSections] = useState(REPORT_SECTIONS.map(([key]) => key))
  const [views, setViews] = useState(['iso'])
  const [meta, setMeta] = useState({ title, author: '', revision: '', notes: '' })
  const showSections = files.includes('pdf')
  const showViews = needsViews(files, sections)
  const count = files.length - Number(files.includes('views')) + (files.includes('views') ? views.length : 0)
  const valid = count > 0 && (!showSections || sections.length > 0) && (!showViews || views.length > 0)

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
      ...meta, title: meta.title.trim() || title,
    })
  }
  return <dialog className="export-dialog" ref={dialog} aria-labelledby="export-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={onSubmit}>
      <header className="export-header">
        <div><h2 id="export-heading">导出设计资料</h2><p>按收件人的用途勾选文件、PDF 章节和三维视图。</p></div>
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
          <CheckOptions items={REPORT_SECTIONS} selected={sections} onChange={setSections} />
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
        <span>{!valid ? '请选择要导出的文件、章节和视图' : count > 1 ? `${count} 个文件打包为 ZIP` : '下载单个文件'}</span>
        <div>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="cad-primary" disabled={busy || !valid}>{busy ? '正在生成资料…' : '导出所选资料'}</button>
        </div>
      </footer>
    </form>
  </dialog>
}
