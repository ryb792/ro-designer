import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from 'reactflow'
import Canvas from './Canvas.jsx'
import { SCHEMATIC_VIEWS, schematicViewNodes } from './designExport.js'
import { terminalUsage } from './electricalConnections.js'
import { schematicLayout } from './schematicLayout.js'

const viewIds = new Set(SCHEMATIC_VIEWS.map(([id]) => id))
const SVG = 'http://www.w3.org/2000/svg'
const HTML = 'http://www.w3.org/1999/xhtml'
const PAPER_PADDING = 30
const noop = () => {}
let captureSequence = 0

function readCanvasStyles() {
  // Use the same same-origin styles as the editor to retain the icon colors,
  // port junctions and wire bridges in the printable copy.
  const selectors = /\.(?:react-flow|schematic-|comp-node|node-name|port-)/
  const rules = ['* { box-sizing: border-box; }']
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule.selectorText && selectors.test(rule.selectorText)) rules.push(rule.cssText)
      }
    } catch (error) {
      if (error.name !== 'SecurityError') throw error
    }
  }
  return rules.join('\n')
}

function expectedEdges(nodes, edges, showWater, showElectrical) {
  const ports = new Map(nodes.filter(node => !node.hidden).map(node => [node.id,
    new Set(node.data.compDef.ports.map(port => port.id))]))
  return edges.filter(edge => !edge.hidden && (edge.data?.elec ? showElectrical : showWater)
    && ports.get(edge.source)?.has(edge.sourceHandle) && ports.get(edge.target)?.has(edge.targetHandle)).length
}

async function measuredViewport(host, captureId, nodeCount, edgeCount) {
  const deadline = performance.now() + 7000
  while (performance.now() < deadline) {
    const viewport = host.querySelector(`#${captureId} .react-flow__viewport`)
    const renderedNodes = [...(viewport?.querySelectorAll('.react-flow__node') ?? [])]
    if (viewport && renderedNodes.length === nodeCount
      && renderedNodes.every(node => node.style.visibility === 'visible')
      && viewport.querySelectorAll('.react-flow__edge-path').length === edgeCount) return viewport
    await new Promise(resolve => setTimeout(resolve, 16))
  }
  throw new Error('原理图未能在规定时间内绘制完成。')
}

function canvasBounds(nodes, viewport) {
  const boxes = nodes.map(({ position, data }) => {
    const { width, height } = schematicLayout(data.compDef)
    return { x: position.x, y: position.y, width, height }
  })
  for (const path of viewport.querySelectorAll('.react-flow__edge-path, .schematic-wire-bridge')) {
    boxes.push(path.getBBox())
  }
  const x = Math.floor(Math.min(...boxes.map(box => box.x)) - PAPER_PADDING)
  const y = Math.floor(Math.min(...boxes.map(box => box.y)) - PAPER_PADDING)
  return { x, y, width: Math.ceil(Math.max(...boxes.map(box => box.x + box.width)) + PAPER_PADDING - x),
    height: Math.ceil(Math.max(...boxes.map(box => box.y + box.height)) + PAPER_PADDING - y) }
}

async function viewportPng(viewport, nodes, styles) {
  const bounds = canvasBounds(nodes, viewport)
  const scale = Math.min(2, 3600 / Math.max(bounds.width, bounds.height), Math.sqrt(7500000 / (bounds.width * bounds.height)))
  const width = Math.max(1, Math.round(bounds.width * scale))
  const height = Math.max(1, Math.round(bounds.height * scale))
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', width)
  svg.setAttribute('height', height)
  svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`)
  const css = document.createElementNS(SVG, 'style')
  css.textContent = styles
  const surface = document.createElementNS(SVG, 'foreignObject')
  surface.setAttribute('width', bounds.width)
  surface.setAttribute('height', bounds.height)
  const shell = document.createElementNS(HTML, 'div')
  shell.className = 'react-flow schematic-canvas'
  Object.assign(shell.style, { position: 'relative', width: `${bounds.width}px`, height: `${bounds.height}px`,
    fontFamily: getComputedStyle(document.body).fontFamily, fontSize: '13px' })
  const clone = viewport.cloneNode(true)
  const included = new Set(nodes.map(node => node.id))
  for (const card of clone.querySelectorAll('.react-flow__node')) {
    if (!included.has(card.dataset.id)) card.remove()
  }
  clone.style.transform = `translate(${-bounds.x}px, ${-bounds.y}px)`
  shell.append(clone)
  surface.append(shell)
  svg.append(css, surface)

  // The self-contained SVG data URL can be rasterized by Edge without loading
  // any other resource or copying the visible browser viewport.
  const source = new XMLSerializer().serializeToString(svg)
  const graphic = new Image()
  graphic.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
  try { await graphic.decode() } catch { throw new Error('无法生成原理图打印图像。') }
  const paper = document.createElement('canvas')
  paper.width = width
  paper.height = height
  const context = paper.getContext('2d', { alpha: false })
  if (!context) throw new Error('无法创建原理图图像。')
  context.fillStyle = '#f1f6fa'
  context.fillRect(0, 0, width, height)
  context.drawImage(graphic, 0, 0)
  return paper.toDataURL('image/png')
}

export async function captureSchematicViews({ nodes, edges, views, wireColors }) {
  const selected = [...new Set(views)].filter(id => viewIds.has(id))
  const visibleNodes = nodes.filter(node => !node.hidden).length
  if (!selected.length || !visibleNodes) return []

  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: 0, width: '1000px', height: '800px', pointerEvents: 'none' })
  document.body.append(host)
  const root = createRoot(host)
  const out = []
  const staticNodes = nodes.map(node => ({ ...node, selected: false, dragging: false }))
  const staticEdges = edges.map(edge => ({ ...edge, selected: false, animated: false }))
  const counts = terminalUsage(staticEdges)
  try {
    const styles = readCanvasStyles()
    for (const id of selected) {
      const included = schematicViewNodes(staticNodes, id)
      if (!included.length) continue
      const showWater = id !== 'electric'
      const showElectrical = id !== 'water'
      const key = `ro-pdf-canvas-${++captureSequence}`
      root.render(createElement(ReactFlowProvider, { key }, createElement(Canvas, {
        captureId: key, nodes: staticNodes, edges: staticEdges, terminalCounts: counts, showWater, showElectrical, wireColors,
        setNodes: noop, setEdges: noop, onSelect: noop, onDrop: noop, onConnect: noop,
      })))
      const viewport = await measuredViewport(host, key, visibleNodes, expectedEdges(staticNodes, staticEdges, showWater, showElectrical))
      const dataUrl = await viewportPng(viewport, included, styles)
      out.push({ id, data_url: dataUrl })
    }
    return out
  } finally {
    root.unmount()
    host.remove()
  }
}
