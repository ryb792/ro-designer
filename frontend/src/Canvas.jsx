import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, Handle, Position, Background, Controls, MiniMap, SelectionMode, MarkerType,
         useReactFlow, useStoreApi, applyNodeChanges, applyEdgeChanges } from 'reactflow'
import { CompIcon } from './icons.jsx'
import { getComponentFlow } from './componentFlow.js'
import { schematicLayout } from './schematicLayout.js'
import { terminalLimit } from './electricalConnections.js'
import { schematicWireRoutes } from './schematicWireRoutes.js'
import { wireCircuitColors } from './wireCircuitColors.js'
import SchematicFlowEdge from './SchematicFlowEdge.jsx'
import SchematicWireEdge from './SchematicWireEdge.jsx'
import './schematic.css'

const SIDE_POS = { left: Position.Left, right: Position.Right, bottom: Position.Bottom, top: Position.Top }

// 参数摘要：挑 1~2 个关键参数显示在节点上
function paramSummary(compDef, params) {
  return compDef.params
    .filter(p => !['clog', 'tds_in', 'p_pre'].includes(p.key))
    .slice(0, 2)
    .map(p => {
      const v = params[p.key] ?? p.default
      const opt = (p.options || []).find(o => String(o.value) === String(v))
      const txt = opt ? opt.label : (v === true ? '开' : v === false ? '关' : v)
      return txt == null || txt === '' ? null : `${txt}${p.unit ? ` ${p.unit}` : ''}`
    })
    .filter(Boolean).join(' · ')
}

const compactPortNames = { '入（纯水侧）': '纯水入', '出（膜进水端）': '膜进水出' }

const CompNode = memo(function CompNode({ data, selected }) {
  const { compDef, params, resultInfo, terminalCounts, showWater, showElectrical } = data
  const { width, height, headerTop, footerTop, ports } = schematicLayout(compDef)
  const summary = paramSummary(compDef, params)
  const readings = resultInfo ? [
    resultInfo.pressure == null ? null : `${resultInfo.pressure.toFixed(2)} bar`,
    resultInfo.q == null || Math.abs(resultInfo.q) <= 1e-6 ? null : `${resultInfo.q.toFixed(2)} L/min`,
    resultInfo.tds == null ? null : `TDS ${resultInfo.tds.toFixed(0)}`,
  ].filter(Boolean).join(' · ') : ''
  return (
    <div className={`comp-node schematic-node cat-${compDef.category}${selected ? ' selected' : ''}`}
      style={{ width, height }}>
      <div className="schematic-node-heading" style={{ top: headerTop }} title={compDef.name}>
        <span className="schematic-node-symbol"><CompIcon icon={compDef.icon} color="currentColor" size={22} /></span>
        <span className="node-name">{compDef.name}</span>
      </div>
      {ports.map(p => {
        const vertical = p.side === 'left' || p.side === 'right'
        const style = vertical ? { top: p.anchor } : { left: p.anchor }
        const medium = p.elec ? '电气端子' : '水路端口'
        const count = terminalCounts?.get(p.id) || 0
        const portHidden = p.elec ? !showElectrical : !showWater
        const limit = p.elec ? terminalLimit(p, params) : null
        const exceeded = limit !== null && count > limit
        const name = `${compDef.name} · ${medium} ${p.label}`
        const description = p.elec && count ? `${name} · 已接 ${count} 根${exceeded ? `（允许 ${limit} 根）` : ''}` : name
        return (
          <React.Fragment key={p.id}>
            <Handle id={p.id} type="source" position={SIDE_POS[p.side]}
              className={`port port-${p.side}${p.elec ? ' port-elec' : ''}${exceeded ? ' port-over-capacity' : ''}${portHidden ? ' schematic-layer-hidden' : ''}`}
              data-junction={p.elec && count > 1 ? 'true' : undefined} aria-label={name} title={description} style={style} />
            <span className={`schematic-port-label port-label-${p.side}${p.elec ? ' port-label-elec' : ''}${portHidden ? ' schematic-layer-hidden' : ''}`}
              data-port-id={p.id} style={style} aria-hidden="true">
              {compactPortNames[p.label] || p.label}
            </span>
          </React.Fragment>
        )
      })}
      {(readings || summary) && <div className={`schematic-node-detail${readings ? ' has-readings' : ''}`}
        style={{ top: footerTop }} title={readings || summary}>{readings || summary}</div>}
    </div>
  )
})

const nodeTypes = { comp: CompNode }
const edgeTypes = { schematicFlow: SchematicFlowEdge, schematicWire: SchematicWireEdge }
const WATER_COLOR = '#258396'
const ELECTRIC_COLOR = '#ad7626'

export default function Canvas({ nodes, edges, setNodes, setEdges, onDrop, onConnect,
                                 onSelect, cancelCount, arrangeCount, showMap, result, showResult,
                                 edgeMarks, flowPlaying, computedFlow, terminalCounts, showWater = true, showElectrical = true,
                                 captureId, wireColors }) {
  const { screenToFlowPosition, fitView } = useReactFlow()
  const store = useStoreApi()
  const [spacePan, setSpacePan] = useState(false)
  const cancelledConnection = useRef(false)
  const lastStationaryNodes = useRef(nodes)
  const draggingNodes = new Set(nodes.filter(node => node.dragging).map(node => node.id))
  const dragging = draggingNodes.size > 0
  const routeNodes = dragging ? lastStationaryNodes.current : nodes

  useLayoutEffect(() => {
    if (!dragging) lastStationaryNodes.current = nodes
  }, [dragging, nodes])

  useEffect(() => {
    if (!arrangeCount) return
    const frame = requestAnimationFrame(() => fitView({ padding: 0.13, maxZoom: 1, duration: 200 }))
    return () => cancelAnimationFrame(frame)
  }, [arrangeCount, fitView])

  useLayoutEffect(() => {
    const { connectionClickStartHandle, connectionStartHandle, cancelConnection } = store.getState()
    if (!connectionClickStartHandle && !connectionStartHandle) return
    cancelledConnection.current = true
    store.setState({ connectionClickStartHandle: null })
    cancelConnection()
  }, [cancelCount, store])

  useEffect(() => {
    const stop = event => { if (event.type === 'blur' || event.code === 'Space') setSpacePan(false) }
    window.addEventListener('keyup', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keyup', stop)
      window.removeEventListener('blur', stop)
    }
  }, [])

  // 渲染层合并仿真结果：压力（元件端口所在 junction）、流量（元件路径合计）、TDS
  function decorate(node) {
    const counts = terminalCounts?.get(node.id)
    node = { ...node, data: { ...node.data, terminalCounts: counts, showWater, showElectrical } }
    if (!showResult || !result?.ok) return node
    const firstPort = node.data.compDef.ports?.[0]?.id || 'in'
    const jn = result.nodes.find(n => n.members.includes(`${node.id}:${firstPort}`))
    const q = result.elements.filter(e => e.id === node.id)
      .reduce((a, e) => a + Math.abs(e.q_lmin), 0)
    const tdsEl = result.nodes.find(n => n.members.some(m => m.startsWith(node.id + ':')))
    return {
      ...node,
      data: {
        ...node.data,
        resultInfo: {
          pressure: jn?.pressure_bar ?? null,
          q: q > 0 ? q : null,
          tds: tdsEl?.tds_ppm ?? null,
        },
      },
    }
  }

  const flowPaths = new Map(nodes.map(node => [node.id, getComponentFlow(node.data.compDef)]))
  const playback = edgeMarks?.(edges)
  const wireRoutes = useMemo(() => showElectrical ? schematicWireRoutes(routeNodes, edges, showWater) : new Map(),
    [routeNodes, edges, showWater, showElectrical])
  const circuits = useMemo(() => wireColors ?? wireCircuitColors(nodes, edges), [wireColors, nodes, edges])
  const styledEdges = edges.map(edge => {
    const electrical = edge.data?.elec
    const circuit = electrical ? circuits.get(edge.id) : undefined
    const color = electrical ? circuit?.color ?? ELECTRIC_COLOR : edge.selected ? '#115eae' : WATER_COLOR
    const directed = flowPaths.get(edge.source)?.some(path => path.to === edge.sourceHandle)
      || flowPaths.get(edge.target)?.some(path => path.from === edge.targetHandle)
    const active = playback?.get(edge.id)
    const direction = computedFlow ? active?.direction : Number(Boolean(directed || active))
    const arrow = { type: MarkerType.ArrowClosed, color, width: 13, height: 13 }
    const moving = draggingNodes.has(edge.source) || draggingNodes.has(edge.target)
    return { ...edge, type: electrical ? 'schematicWire' : 'schematicFlow', pathOptions: { borderRadius: 12, offset: 16 },
      hidden: edge.hidden || (electrical ? !showElectrical : !showWater), zIndex: electrical ? 1 : edge.zIndex,
      ariaLabel: circuit?.label,
      data: { ...edge.data, wireCircuit: circuit, wireRoute: moving ? null : wireRoutes.get(edge.id), playbackDirection: active?.direction,
        playbackSpeed: flowPlaying ? active?.speed : 0 },
      style: { ...edge.style, stroke: color, strokeWidth: edge.selected ? 3.2 : electrical ? 2.4 : 2,
        strokeDasharray: electrical ? circuit?.dash?.join(' ') ?? '5 4' : undefined },
      markerEnd: !electrical && direction === 1 ? arrow : undefined,
      markerStart: !electrical && direction === -1 ? { ...arrow, orient: 'auto-start-reverse' } : undefined }
  })

  return (
    <ReactFlow
      id={captureId}
      className="schematic-canvas"
      nodes={nodes.map(decorate)}
      edges={styledEdges}
      onNodesChange={changes => setNodes(items => applyNodeChanges(changes, items))}
      onEdgesChange={changes => setEdges(items => applyEdgeChanges(changes, items))}
      onConnect={connection => { if (!cancelledConnection.current) onConnect(connection) }}
      onDrop={(ev) => {
        ev.preventDefault()
        const compId = ev.dataTransfer.getData('application/ro-comp')
        if (!compId) return
        const pos = screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
        onDrop(compId, pos)
      }}
      onDragOver={(ev) => { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move' }}
      onNodeClick={(_, node) => onSelect(node.id)}
      onEdgeClick={() => onSelect(null)}
      onPaneClick={() => onSelect(null)}
      tabIndex={0}
      aria-label="水路与电路原理图"
      onPointerDownCapture={event => {
        if (event.button === 0 && event.target.closest('.react-flow__handle')) cancelledConnection.current = false
        if (event.button !== 2 && event.target.closest('.react-flow__pane')
          && !event.target.closest('button, input, select, textarea, a')) {
          event.currentTarget.focus({ preventScroll: true })
        }
      }}
      onClickCapture={event => {
        if (cancelledConnection.current && event.target.closest('.react-flow__handle')) event.stopPropagation()
      }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.code !== 'Space' || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
          || event.ctrlKey || event.metaKey || event.target !== event.currentTarget) return
        event.preventDefault()
        setSpacePan(true)
      }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSpacePan(false) }}
      selectionOnDrag={!spacePan}
      panOnDrag={spacePan || [1]}
      panActivationKeyCode={null}
      selectionKeyCode={null}
      zoomActivationKeyCode={null}
      selectionMode={SelectionMode.Partial}
      selectionBoxClass="selbox"
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      connectionMode="loose"
      disableKeyboardA11y={true}
      connectionLineStyle={{ stroke: WATER_COLOR, strokeWidth: 2 }}
      fitView={!captureId}
      fitViewOptions={{ padding: 0.13, maxZoom: 1 }}
      proOptions={{ hideAttribution: true }}
      deleteKeyCode={null}
      minZoom={0.3}
      maxZoom={2.5}
    >
      {!captureId && <Background gap={20} size={1.35} color="#cbd9e3" />}
      {!captureId && <Controls showInteractive={false} />}
      {showMap && nodes.length > 5 && <MiniMap pannable zoomable nodeStrokeWidth={2} style={{ width: 140, height: 98 }} />}
      {nodes.length === 0 && <p className="schematic-empty">从左侧添加元件，再连接对应端口</p>}
    </ReactFlow>
  )
}
