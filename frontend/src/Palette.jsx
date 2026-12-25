import React from 'react'
import { CompIcon } from './icons.jsx'

export default function Palette({ lib, onAdd }) {
  const groups = lib.categories.map(cat => ({
    cat,
    items: lib.components.filter(c => c.category === cat.id),
  }))
  return (
    <div className="palette">
      <div className="palette-hint">拖拽到画布（或双击添加）。快捷键：<b>Backspace</b> 删除 · <b>Ctrl+Z/Y</b> 撤销/重做 · <b>Ctrl+D</b> 复制 · <b>方向键</b> 微移（Shift 精调）· <b>Esc</b> 取消选择 · <b>Ctrl+S</b> 保存</div>
      {groups.map(({ cat, items }) => (
        <div key={cat.id} className="palette-group">
          <div className="palette-cat" style={{ '--cat': cat.color }}>{cat.name}</div>
          <div className="palette-items">
            {items.map(c => (
              <div key={c.id}
                   className="palette-item"
                   draggable
                   onDragStart={ev => {
                     ev.dataTransfer.setData('application/ro-comp', c.id)
                     ev.dataTransfer.effectAllowed = 'move'
                   }}
                   onDoubleClick={() => onAdd(c.id)}
                   title={`${c.desc || ''}\n双击也可添加`}>
                <CompIcon icon={c.icon} color={cat.color} size={26} />
                <span>{c.name}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
