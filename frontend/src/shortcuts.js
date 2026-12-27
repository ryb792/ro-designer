const tools = new Map([['m', 'move'], ['r', 'rotate'], ['c', 'connect']])
const editorField = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'

export function isEditorField(target) {
  return Boolean(target?.closest?.(editorField))
}

export function shortcutFor(event, { layout, dialogOpen, ready = true }) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return null
  const key = event.key.toLowerCase()
  const command = event.ctrlKey || event.metaKey
  if (command && key === 's' && !event.shiftKey) return ready && !dialogOpen && !event.repeat ? 'save' : 'consume'
  if (!ready || dialogOpen || isEditorField(event.composedPath?.()[0] ?? event.target)) return null

  let action
  if (command) {
    if (key === 'z') action = event.shiftKey ? 'redo' : 'undo'
    if (key === 'y' && !event.shiftKey) action = 'redo'
  } else if (!event.shiftKey) {
    if (key === 'escape') action = 'cancel'
    else if (key === 'delete') action = 'delete'
    else if (key === 'd') action = 'duplicate'
    else if (layout === '3d') action = tools.get(key)
  }
  return action ? (event.repeat ? 'consume' : action) : null
}
