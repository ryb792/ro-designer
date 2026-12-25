import React, { useState } from 'react'
import { CompIcon } from './icons.jsx'

export default function Palette({ lib, onAdd }) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const groups = lib.categories.map(cat => ({
    cat, items: lib.components.filter(component => component.category === cat.id
      && (!term || [component.name, component.id, component.desc].some(value => value?.toLowerCase().includes(term)))),
  })).filter(group => group.items.length)
  return <aside className="cad-library" aria-label="元件库">
    <div className="cad-library-head">
      <h2>元件库</h2>
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        aria-label="搜索元件" placeholder="搜索元件" />
    </div>
    <div className="cad-library-items">
      {groups.map(({ cat, items }) => <section key={cat.id}>
        <div className="palette-cat" style={{ '--cat': cat.color }}>{cat.name}</div>
        <div className="palette-items">{items.map(component => <button
          type="button" key={component.id} className="palette-item" draggable
          onDragStart={event => {
            event.dataTransfer.setData('application/ro-comp', component.id)
            event.dataTransfer.effectAllowed = 'move'
          }}
          onClick={() => onAdd(component.id)} title={component.desc}>
          <CompIcon icon={component.icon} color={cat.color} size={22} />
          <span>{component.name}</span><b aria-hidden="true">+</b>
        </button>)}</div>
      </section>)}
      {!groups.length && <p className="cad-muted">没有匹配的元件</p>}
    </div>
  </aside>
}
