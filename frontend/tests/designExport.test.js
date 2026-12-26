import assert from 'node:assert/strict'
import test from 'node:test'
import { materialCsv, needsViews, parseDesignFile } from '../src/designExport.js'

test('view selection follows the selected files and chapters', () => {
  assert.equal(needsViews(['pdf'], ['overview', 'hydraulic']), false)
  assert.equal(needsViews(['pdf'], ['assembly']), true)
  assert.equal(needsViews(['project', 'views'], []), true)
  assert.equal(needsViews(['project'], ['assembly']), false)
})

test('exported project data and older saved projects restore the same design graph', () => {
  const graph = { nodes: [{ id: 'A', component_id: 'pump', params: {} }], edges: [],
    assembly: { tubes: { confirmed: { lock: { cutLength: 250 } } } } }
  const project = parseDesignFile(`\uFEFF${JSON.stringify({ title: ' 厨下方案 ', graph })}`)
  assert.deepEqual(project, { title: '厨下方案', graph })
  assert.deepEqual(parseDesignFile(JSON.stringify(graph)), { title: '', graph })
  assert.throws(() => parseDesignFile('{"graph":{"nodes":[null],"edges":[]}}'), /元件或连线/)
})

test('material CSV uses spreadsheet-safe UTF-8 with full text', () => {
  const csv = materialCsv([{ item: '=RO配件', quantity: 3, unit: '个', price: 10, total: 30, note: '"整盒"' }])
  assert.equal(csv.charCodeAt(0), 0xFEFF)
  assert.match(csv, /"'=RO配件"/)
  assert.match(csv, /"""整盒"""/)
})
