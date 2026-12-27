import assert from 'node:assert/strict'
import test from 'node:test'
import { shortcutFor } from '../src/shortcuts.js'

const field = { closest: () => ({}) }
const keyboard = (key, modifiers = {}, scope = {}) => shortcutFor({ key, ...modifiers }, { layout: '3d', ...scope })

test('project operations use one exact chord and do not use browser bookmark or navigation keys', () => {
  assert.equal(keyboard('s', { ctrlKey: true }), 'save')
  assert.equal(keyboard('s', { metaKey: true }), 'save')
  assert.equal(keyboard('z', { ctrlKey: true }), 'undo')
  assert.equal(keyboard('z', { ctrlKey: true, shiftKey: true }), 'redo')
  assert.equal(keyboard('y', { ctrlKey: true }), 'redo')
  assert.equal(keyboard('D'), 'duplicate')
  assert.equal(keyboard('Delete'), 'delete')
  assert.equal(keyboard('Escape'), 'cancel')
  assert.equal(keyboard('Backspace'), null)
  assert.equal(keyboard('d', { ctrlKey: true }), null)
  assert.equal(keyboard('w', { ctrlKey: true }), null)
  assert.equal(keyboard('Delete', { ctrlKey: true, altKey: true }), null)
  assert.equal(keyboard('s', { ctrlKey: true, shiftKey: true }), null)
})

test('assembly tools do not fire from the schematic or modified key presses', () => {
  for (const [key, action] of [['m', 'move'], ['r', 'rotate'], ['c', 'connect']]) {
    assert.equal(keyboard(key), action)
    assert.equal(keyboard(key, {}, { layout: '2d' }), null)
    for (const modifier of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey']) {
      assert.equal(keyboard(key, { [modifier]: true }), null)
    }
  }
})

test('forms and IME consume their own editing keys while the project can still be saved', () => {
  for (const key of ['d', 'r', 'Delete', 'Backspace', 'Escape', 'z', 'y']) {
    assert.equal(keyboard(key, { target: field, ctrlKey: key === 'z' || key === 'y' }), null)
  }
  assert.equal(keyboard('s', { target: field, ctrlKey: true }), 'save')
  assert.equal(keyboard('Delete', { composedPath: () => [field] }), null)
  assert.equal(keyboard('Delete', { isComposing: true }), null)
  assert.equal(keyboard('d', { keyCode: 229 }), null)
  assert.equal(keyboard('Delete', { defaultPrevented: true }), null)
})

test('the export modal traps its own keys and held keys do not repeat project edits', () => {
  for (const key of ['d', 'm', 'Delete', 'Escape']) {
    assert.equal(keyboard(key, {}, { dialogOpen: true }), null)
  }
  assert.equal(keyboard('s', { ctrlKey: true }, { dialogOpen: true }), 'consume')
  assert.equal(keyboard('s', { ctrlKey: true }, { ready: false }), 'consume')
  assert.equal(keyboard('s', { ctrlKey: true, repeat: true }), 'consume')
  assert.equal(keyboard('Delete', { repeat: true }), 'consume')
})
