import React, { useEffect, useRef } from 'react'
import './exportDialog.css'

export default function WorkbenchDialog({ title, onClose, children, className = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])
  return <dialog ref={ref} className={`export-dialog workbench-dialog ${className}`} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="export-header"><h2>{title}</h2>
      <button type="button" onClick={onClose} aria-label="关闭工作区">×</button>
    </header>
    <div className="workbench-dialog-body">{children}</div>
  </dialog>
}
