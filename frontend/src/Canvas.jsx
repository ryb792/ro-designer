import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ReactFlow, Handle, Position, Background, Controls, MiniMap, SelectionMode,
         useReactFlow, useStoreApi, applyNodeChanges, applyEdgeChanges } from 'reactflow'
import { CompArt } from './art.jsx'

const SIDE_POS = { left: Position.Left, right: Position.Right, bottom: Position.Bottom, top: Position.Top }

// v2 图形的端口坐标（150×100 绝对坐标）：left/right=边缘 x=0/150，top/bottom=y=0/100
const PORT_POS = {
  inlet: { right: { x: 150, y: 50 } },
  regulator: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  pp: { left: { x: 0, y: 35.5 }, right: { x: 150, y: 35.5 } },
  udf: { left: { x: 0, y: 35.5 }, right: { x: 150, y: 35.5 } },
  cto: { left: { x: 0, y: 35.5 }, right: { x: 150, y: 35.5 } },
  uf: { left: { x: 0, y: 35.5 }, right: { x: 150, y: 35.5 } },
  t33: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  ro_mem: { left: { x: 0, y: 53 }, perm: { x: 62, y: 100 }, conc: { x: 150, y: 53 } },
  pump: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  ratio_valve: { left: { x: 0, y: 50 } },
  flush_kit: { left: { x: 0, y: 50 } },
  check_valve: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  solenoid_inlet: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  tee: { p1: { x: 0, y: 50 }, p2: { x: 150, y: 50 }, p3: { x: 75, y: 100 } },
  elbow: { top: { x: 75, y: 0 }, right: { x: 150, y: 50 } },
  union: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  reducer: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  ball_valve: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  pipe: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  tank: { top: { x: 92, y: 0 } },
  faucet: { bottom: { x: 87, y: 100 } },
  gauge: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  tds_probe: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 } },
  high_switch: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 }, e1: { x: 67, y: 0 }, e2: { x: 83, y: 0 } },
  low_switch: { left: { x: 0, y: 50 }, right: { x: 150, y: 50 }, e1: { x: 67, y: 0 }, e2: { x: 83, y: 0 } },
  controller: { dc_plus: { x: 24, y: 30 }, dc_minus: { x: 24, y: 55 },
                o_pump_p: { x: 140, y: 35 }, o_pump_m: { x: 140, y: 58 },
                o_inlet_p: { x: 54, y: 100 }, o_inlet_m: { x: 80, y: 100 },
                o_flush_p: { x: 63, y: 0 }, o_flush_m: { x: 87, y: 0 } },
  power: { e_plus: { x: 150, y: 46 }, e_minus: { x: 150, y: 54 } },
  relay: { c_plus: { x: 76, y: 0 }, c_minus: { x: 98, y: 0 }, com: { x: 72, y: 100 }, no: { x: 102, y: 100 } },
}

function portPos(compId, port) {
  const t = (PORT_POS[compId] || {})[port.id]
  if (t) return t
  if (port.side === 'left') return { x: 0, y: 50 }
  if (port.side === 'right') return { x: 150, y: 50 }
  if (port.side === 'top') return { x: 75, y: 0 }
  return { x: 75, y: 100 }
}

// 可见接头：水口=白色凸出快接头（杆+卡环），电端子=金色接线柱
function PortStub({ x, y, side }) {
  const fill = 'var(--card)', ring = 'var(--muted)', st = 'var(--viz-series-9)'
  if (side === 'left') return (
    <g>
      <rect x="0" y={y - 3.5} width="11" height="7" rx="1.5" fill={fill} stroke={st} strokeWidth="1"/>
      <rect x="11" y={y - 5} width="5" height="10" rx="1" fill={ring} stroke={st} strokeWidth="0.9"/>
    </g>)
  if (side === 'right') return (
    <g>
      <rect x="139" y={y - 3.5} width="11" height="7" rx="1.5" fill={fill} stroke={st} strokeWidth="1"/>
      <rect x="134" y={y - 5} width="5" height="10" rx="1" fill={ring} stroke={st} strokeWidth="0.9"/>
    </g>)
  if (side === 'top') return (
    <g>
      <rect x={x - 3.5} y="0" width="7" height="11" rx="1.5" fill={fill} stroke={st} strokeWidth="1"/>
      <rect x={x - 5} y="11" width="10" height="5" rx="1" fill={ring} stroke={st} strokeWidth="0.9"/>
    </g>)
  return (
    <g>
      <rect x={x - 3.5} y="89" width="7" height="11" rx="1.5" fill={fill} stroke={st} strokeWidth="1"/>
      <rect x={x - 5} y="84" width="10" height="5" rx="1" fill={ring} stroke={st} strokeWidth="0.9"/>
    </g>)
}

function TermStub({ x, y, side }) {
  const gold = 'var(--viz-series-6)', deep = '#d97706'
  if (side === 'left') return (
    <g>
      <rect x="0" y={y - 2} width="10" height="4" rx="1" fill={gold}/>
      <circle cx="13" cy={y} r="3.4" fill={gold} stroke={deep} strokeWidth="0.9"/>
    </g>)
  if (side === 'right') return (
    <g>
      <rect x="140" y={y - 2} width="10" height="4" rx="1" fill={gold}/>
      <circle cx="137" cy={y} r="3.4" fill={gold} stroke={deep} strokeWidth="0.9"/>
    </g>)
  if (side === 'top') return (
    <g>
      <rect x={x - 2} y="0" width="4" height="10" rx="1" fill={gold}/>
      <circle cx={x} cy="13" r="3.4" fill={gold} stroke={deep} strokeWidth="0.9"/>
    </g>)
  return (
    <g>
      <rect x={x - 2} y="90" width="4" height="10" rx="1" fill={gold}/>
      <circle cx={x} cy="87" r="3.4" fill={gold} stroke={deep} strokeWidth="0.9"/>
    </g>)
}

// 参数摘要：挑 1~2 个关键参数显示在节点上
function paramSummary(compDef, params) {
  return compDef.params
    .filter(p => !['clog', 'tds_in', 'p_pre'].includes(p.key))
    .slice(0, 2)
    .map(p => {
      const v = params[p.key]
      const opt = (p.options || []).find(o => String(o.value) === String(v))
      const txt = opt ? opt.label : (v === true ? '开' : v === false ? '关' : v)
      return (txt === undefined || txt === '') ? null : `${p.label} ${txt}${p.unit || ''}`
    })
    .filter(Boolean).join(' · ')
}

const CompNode = memo(function CompNode({ data, selected }) {
  const { compDef, params, resultInfo } = data
  const ports = compDef.ports || []
  const summary = paramSummary(compDef, params)
  const hasResult = resultInfo && (resultInfo.pressure != null || resultInfo.q != null || resultInfo.tds != null)
  return (
    <div className={`comp-node cat-${compDef.category} ${selected ? 'selected' : ''}`}>
      {ports.map(p => {
        const pos = portPos(compDef.id, p)
        const style = p.side === 'left' || p.side === 'right' ? { top: pos.y } : { left: pos.x }
        return (
          <Handle
            key={p.id}
            id={p.id}
            type="source"
            position={SIDE_POS[p.side] || Position.Right}
            className={`port port-${p.side} ${p.elec ? 'port-elec' : ''}`}
            style={style}
          />
        )
      })}
      {hasResult && (
        <div className="node-badges">
          {resultInfo.pressure != null &&
            <span className="badge bp">{resultInfo.pressure.toFixed(2)} bar</span>}
          {resultInfo.q != null && Math.abs(resultInfo.q) > 1e-6 &&
            <span className="badge bq">{resultInfo.q.toFixed(2)} L/min</span>}
          {resultInfo.tds != null && resultInfo.tds > 0 &&
            <span className="badge bt">TDS {resultInfo.tds.toFixed(0)}</span>}
        </div>
      )}
      <svg viewBox="0 0 150 100" className="node-art" width="156" height="104">
        <CompArt compId={compDef.id} />
        {ports.map(p => {
          const pos = portPos(compDef.id, p)
          const lbl = (
            <text key={p.id + ':lbl'} x={pos.x + (p.side === 'left' ? 8 : p.side === 'right' ? -8 : 14)}
                  y={p.side === 'top' ? 9 : p.side === 'bottom' ? 92 : pos.y - 8}
                  textAnchor={p.side === 'right' ? 'end' : 'middle'}
                  fontSize="9.5" className="port-label">
              {p.label}
            </text>
          )
          return [
            p.elec
              ? <TermStub key={p.id} x={pos.x} y={pos.y} side={p.side} />
              : <PortStub key={p.id} x={pos.x} y={pos.y} side={p.side} />,
            lbl,
          ]
        })}
      </svg>
      <div className="node-cap">
        <span className="node-name">{compDef.name}</span>
        {summary && <span className="node-sub">{summary}</span>}
      </div>
    </div>
  )
})

const nodeTypes = { comp: CompNode }

export default function Canvas({ nodes, edges, setNodes, setEdges, onDrop, onConnect,
                                 onSelect, cancelCount, result, showResult }) {
  const { screenToFlowPosition } = useReactFlow()
  const store = useStoreApi()
  const [spacePan, setSpacePan] = useState(false)
  const cancelledConnection = useRef(false)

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

  return (
    <ReactFlow
      nodes={nodes.map(decorate)}
      edges={edges}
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
      connectionMode="loose"
      disableKeyboardA11y={true}
      defaultEdgeOptions={{ type: 'default',
                            style: { stroke: '#60a5fa', strokeWidth: 2.5 } }}
      fitView
      fitViewOptions={{ padding: 0.12, maxZoom: 0.85 }}
      proOptions={{ hideAttribution: true }}
      deleteKeyCode={null}
      minZoom={0.3}
      maxZoom={2.5}
    >
      <Background gap={18} size={1} />
      <Controls showInteractive={false} />
      <MiniMap pannable zoomable nodeStrokeWidth={3} />
    </ReactFlow>
  )
}
