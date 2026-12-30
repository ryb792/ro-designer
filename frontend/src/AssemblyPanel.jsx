import React, { useEffect, useState } from 'react'
import { DIMENSION_KEYS } from './assembly.js'
import { getComponentFlow } from './componentFlow.js'
import { ParameterFields } from './Inspector.jsx'
import { createTubeLock, TUBE_PROFILES } from './routing3d.js'

export function NumberField({ label, value, onCommit, minimum = -100000, step = 'any', title, disabled }) {
  const formatted = Number.isFinite(value) ? String(Number(value.toFixed(3))) : ''
  const [text, setText] = useState(formatted)
  useEffect(() => { setText(formatted) }, [formatted])

  function commit() {
    const number = Number(text)
    if (!text.trim() || !Number.isFinite(number) || number < minimum) setText(formatted)
    else if (number !== Number(formatted)) onCommit(number)
  }
  return <label className="cad-field" title={title}>
    <span>{label}</span>
    <input type="number" step={step} min={minimum} value={text} disabled={disabled} onChange={event => setText(event.target.value)}
      onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </label>
}

const dimensions = ['宽 X', '高 Y', '深 Z']
const coordinates = ['X', 'Y', 'Z']
const mm = number => Number.isFinite(number) ? `${number.toFixed(1)} mm` : '—'

function TripleFields({ labels, values, onCommit, minimum, locked = [] }) {
  return <div className="cad-fields">{labels.map((label, index) => <NumberField key={label} label={label}
    value={values[index]} onCommit={value => onCommit(index, value)} minimum={minimum} disabled={locked.includes(index)} />)}</div>
}

function CabinetPanel({ cabinet, onCabinet, count, diagnostics, onChecks, obstructions, onObstruction }) {
  function update(id, patch) {
    onObstruction(obstructions.map(obstruction => obstruction.id === id ? { ...obstruction, ...patch } : obstruction))
  }
  function add(sink) {
    const size = sink
      ? [Math.min(420, cabinet.width * 0.65), Math.min(180, cabinet.height * 0.4), Math.min(340, cabinet.depth * 0.7)]
      : [100, 100, 100]
    onObstruction([...obstructions, { id: `obstruction-${crypto.randomUUID()}`,
      name: sink ? '水槽占位' : '柜内障碍物', position: [0, sink ? cabinet.height - size[1] : 0, 0], size }])
  }
  return <div className="cad-inspector">
    <div className="cad-section-title"><h2>柜内净空</h2><span>mm</span></div>
    <p className="cad-muted">输入可用的内部尺寸。X 为宽，Y 为高，Z 为深。</p>
    <TripleFields labels={dimensions} values={DIMENSION_KEYS.map(key => cabinet[key])}
      onCommit={(index, value) => onCabinet(DIMENSION_KEYS[index], value)} minimum={50} />
    <details className="cad-details" open={obstructions.length > 0 ? true : undefined}>
      <summary>柜内障碍物{obstructions.length ? ` · ${obstructions.length}` : ''}</summary>
      <p className="cad-muted">用可调尺寸的包络表示水槽、存水弯或柜门铰链。布管和拆装检查会避让这些区域。</p>
      <div className="cad-panel-actions">
        <button type="button" onClick={() => add(true)}>添加水槽占位</button>
        <button type="button" onClick={() => add(false)}>添加障碍物</button>
      </div>
      {obstructions.map(item => <div className="cad-waypoint" key={item.id}>
        <div className="cad-waypoint-head">
          <label className="cad-field"><span>障碍物名称</span><input defaultValue={item.name}
            onBlur={event => update(item.id, { name: event.target.value.trim() || item.name })} /></label>
          <button type="button" className="danger" aria-label={`删除${item.name}`}
            onClick={() => onObstruction(obstructions.filter(obstruction => obstruction.id !== item.id))}>×</button>
        </div>
        <TripleFields labels={dimensions} values={item.size} minimum={1}
          onCommit={(index, value) => update(item.id, { size: item.size.map((old, i) => i === index ? value : old) })} />
        <h3>底面中心 <small>mm</small></h3>
        <TripleFields labels={coordinates} values={item.position}
          onCommit={(index, value) => update(item.id, { position: item.position.map((old, i) => i === index ? value : old) })} />
      </div>)}
    </details>
    <div className="cad-panel-summary">
      <span><strong>{count}</strong> 个元件</span>
      <button type="button" className={diagnostics.length ? 'cad-indicator warn' : 'cad-indicator'}
        onClick={onChecks}>{diagnostics.length ? `${diagnostics.length} 项检查` : '查看装配检查'}</button>
    </div>
  </div>
}

function PortPanel({ item, onPlacement }) {
  const [chosen, setChosen] = useState('')
  const ports = Object.values(item.ports).filter(port => port.medium === 'water')
  const port = ports.find(option => option.id === chosen) || ports[0]
  if (!port) return null
  const set = (key, value) => onPlacement({ dimensions: { ...item.placement.dimensions,
    ports: { ...item.placement.dimensions.ports, [port.id]: { ...item.placement.dimensions.ports?.[port.id], [key]: value } },
  } })
  return <details className="cad-details">
    <summary>接口规格</summary>
    <select aria-label="水路接口" value={port.id} onChange={event => setChosen(event.target.value)}>
      {ports.map(option => <option key={option.id} value={option.id}>{option.label} · Ø{option.outerDiameter} mm</option>)}
    </select>
    <div className="cad-fields cad-port-fields">
      <NumberField label="管外径" value={port.outerDiameter} minimum={1} onCommit={value => set('outerDiameter', value)} />
      <NumberField label="插入深度" value={port.insertionDepth} minimum={0} onCommit={value => set('insertionDepth', value)} />
      <NumberField label="直管留量" value={port.straightLength} minimum={0} onCommit={value => set('straightLength', value)} />
    </div>
    <p className="cad-muted">单位为 mm。请按实物快接口的管外径、插入深度与出管要求填写。</p>
  </details>
}

function PartPanel({ item, onPlacement, onParam, onMove, onRotate, onDelete, onDuplicate, controlContext }) {
  const { placement, spec } = item
  const flows = getComponentFlow(item.node.data.compDef)
  function coordinate(key, index, value) {
    onPlacement({ [key]: placement[key].map((existing, i) => i === index ? value : existing) })
  }
  return <div className="cad-inspector">
    <div className="cad-section-title"><h2>{item.label}</h2><span>元件</span></div>
    {flows.length > 0 && <div className="cad-flow-summary">
      <strong>水流方向</strong>
      {flows.map(({ from, to, label }) => <span key={`${from}:${to}`}>{label}</span>)}
    </div>}
    <label className="cad-field cad-full"><span>元件备注或型号</span>
      <input key={placement.name} defaultValue={placement.name} placeholder={item.node.data.compDef?.name}
        onBlur={event => { if (event.target.value.trim() !== placement.name) onPlacement({ name: event.target.value.trim() }) }}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    </label>
    <h3>位置 <small>mm</small></h3>
    <label className="cad-option cad-mount"><input type="checkbox" checked={item.placement.pinned === true}
      onChange={event => onPlacement({ pinned: event.target.checked })} />自动排布时固定此元件</label>
    {spec.mountingHeight != null && <label className="cad-option cad-mount">
      <input type="checkbox" checked={item.countertop} onChange={event => onPlacement({
        mount: event.target.checked ? 'countertop' : 'free', position: placement.position, rotation: placement.rotation,
      })} />台面安装 · 高度随柜内净高调整
    </label>}
    <TripleFields labels={coordinates} values={placement.position} locked={item.countertop ? [1] : []}
      onCommit={(i, value) => coordinate('position', i, value)} />
    <h3>旋转 <small>°</small></h3>
    <TripleFields labels={coordinates} values={placement.rotation} locked={item.countertop ? [0, 2] : []}
      onCommit={(i, value) => coordinate('rotation', i, value)} />
    <h3>元件外形 <small>mm</small></h3>
    <TripleFields labels={dimensions} values={spec.size} minimum={1}
      onCommit={(i, value) => onPlacement({ dimensions: { ...placement.dimensions, [DIMENSION_KEYS[i]]: value } })} />
    <p className="cad-muted">通用参考模型。选定型号后按规格书或实测尺寸修改。</p>
    {spec.reference?.url && <p className="cad-muted">外形尺寸参考 {spec.reference.label}</p>}
    <PortPanel item={item} onPlacement={onPlacement} />
    {(item.node.data.compDef.params.length > 0 || item.node.data.compDef.ports.some(port => port.elec)) &&
    <details className="cad-details">
      <summary>仿真与选型参数</summary>
      <ParameterFields compDef={item.node.data.compDef} params={item.node.data.params}
        onChange={onParam} controlContext={controlContext} />
    </details>}
    <div className="cad-panel-actions">
      <button type="button" onClick={onMove}>移动</button>
      <button type="button" onClick={onRotate}>旋转</button>
      <button type="button" onClick={onDuplicate}>复制</button>
      <button type="button" className="danger" onClick={onDelete}>删除</button>
    </div>
  </div>
}

function RoutePath({ route, settings = {}, onRoute, workPoint, onWorkPoint, wire }) {
  const manual = Array.isArray(settings.waypoints) && settings.waypoints.length > 0
  const points = manual ? settings.waypoints : route.waypoints || []
  const locked = route.locked
  const hasPorts = Boolean(route.start.position && route.end.position)

  function setPoint(index, coordinate, value) {
    onRoute({ ...settings, waypoints: points.map((point, i) => i === index ? point.map((old, j) => j === coordinate ? value : old) : point) })
  }
  function addPoint() {
    if (!hasPorts) return
    const index = workPoint == null ? points.length : workPoint + 1
    const a = points[index - 1] || route.start.position
    const b = points[index] || route.end.position
    const middle = a.map((value, i) => (value + b[i]) / 2)
    const next = points.toSpliced(index, 0, middle)
    onRoute({ ...settings, waypoints: next })
    onWorkPoint(index)
  }
  function auto() {
    const { waypoints, ...rest } = settings
    onRoute(rest)
    onWorkPoint(null)
  }

  return <>
    <div className="cad-section-title cad-path-title"><h3>路径</h3><span>{locked ? '已锁定' : manual ? '手动' : '自动'}</span></div>
    {!locked && <div className="cad-panel-actions">
      <button type="button" onClick={auto} disabled={!manual}>{wire ? '恢复自动走线' : '自动布管'}</button>
      {manual ? <button type="button" onClick={addPoint} disabled={!hasPorts}>添加路径点</button>
        : <button type="button" disabled={!hasPorts} onClick={() => {
          if (!points.length) addPoint()
          else { onRoute({ ...settings, waypoints: points }); onWorkPoint(0) }
        }}>手动编辑</button>}
    </div>}
    {!locked && manual && points.map((point, index) => <div key={index} className={`cad-waypoint ${workPoint === index ? 'active' : ''}`}>
      <div className="cad-waypoint-head">
        <button type="button" onClick={() => onWorkPoint(index)}>路径点 {index + 1}</button>
        <button type="button" className="danger" onClick={() => {
          if (points.length === 1) auto()
          else { onRoute({ ...settings, waypoints: points.filter((_, i) => i !== index) }); onWorkPoint(null) }
        }} aria-label={`删除路径点 ${index + 1}`}>×</button>
      </div>
      <TripleFields labels={coordinates} values={point} onCommit={(axis, value) => setPoint(index, axis, value)} />
    </div>)}
  </>
}

function TubePanel(props) {
  const { route, settings = {}, onRoute, onWorkPoint, onDelete } = props
  const locked = route.locked
  const status = locked ? route.valid ? '已锁定' : '锁定待复核' : route.valid ? '已校验' : '草稿'

  function toggleLock() {
    if (locked) {
      const { lock, ...remaining } = settings
      onRoute(remaining)
    } else {
      const lock = createTubeLock(route)
      if (lock) onRoute({ ...settings, lock })
    }
    onWorkPoint(null)
  }
  return <div className="cad-inspector">
    <div className="cad-section-title"><h2>水管</h2><span>{status}</span></div>
    <p className="cad-muted">{route.name}</p>
    <div className="cad-panel-summary">
      <span>{locked && !route.valid ? '原裁管长度' : '裁管长度'} <strong>{mm(route.cutLength)}</strong></span>
      <span>弯曲半径 ≥ <strong>{mm(route.profile.minBendRadius)}</strong></span>
    </div>
    {!route.valid && <ul className="cad-tube-issues">{route.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
    <div className="cad-panel-actions">
      <button type="button" onClick={toggleLock} disabled={!locked && !route.valid}>{locked ? '解除锁定' : '锁定管路'}</button>
    </div>
    {locked && <p className="cad-muted">{route.valid ? '管形和裁管长度已保留。解除后可调整管材或路径。'
      : '保留原管形和长度。恢复安装条件，或解除锁定后调整路径。'}</p>}
    <label className="cad-field cad-full"><span>管材规格</span>
      <select disabled={locked} value={settings.profile || route.profile.id} onChange={event => {
        const { outerDiameter, innerDiameter, minBendRadius, ...rest } = settings
        onRoute({ ...rest, profile: event.target.value })
      }}>{Object.values(TUBE_PROFILES).map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}</select>
    </label>
    <details className="cad-details">
      <summary>管材尺寸与弯曲约束</summary>
      <div className="cad-fields">
        {[['outerDiameter', '外径'], ['innerDiameter', '内径'], ['minBendRadius', '最小半径']].map(([key, label]) =>
          <NumberField key={key} label={label} value={route.profile[key]} minimum={0.1} disabled={locked}
            onCommit={value => onRoute({ ...settings, [key]: value })} />)}
      </div>
    </details>
    <RoutePath {...props} />
    <div className="cad-panel-actions"><button type="button" className="danger" onClick={onDelete}>删除水管</button></div>
  </div>
}

function WirePanel(props) {
  const { route, onDelete } = props
  return <div className="cad-inspector">
    <div className="cad-section-title"><h2>电线</h2><span>虚线</span></div>
    <p className="cad-muted">{route.name}</p>
    <RoutePath {...props} />
    <div className="cad-panel-actions"><button type="button" className="danger" onClick={onDelete}>删除电线</button></div>
  </div>
}

export default function AssemblyPanel(props) {
  const { item, route, cabinet, snapshot, onCabinet, onChecks, wire } = props
  if (item) return <PartPanel key={item.id} {...props} />
  if (route && wire) return <WirePanel key={route.edge.id} {...props} />
  if (route) return <TubePanel key={route.edge.id} {...props} />
  return <CabinetPanel cabinet={cabinet} onCabinet={onCabinet} count={snapshot.items.length}
    diagnostics={snapshot.diagnostics} onChecks={onChecks} obstructions={props.obstructions} onObstruction={props.onObstruction} />
}

export function AssemblyChecks({ scene, onLocate, showBend = false }) {
  const routes = Object.values(scene.routes)
  return <div className="cad-inspector">
    <div className="cad-section-title"><h2>装配检查</h2><span>{scene.diagnostics.length} 项</span></div>
    {scene.diagnostics.length ? <div className="cad-check-list">
      {scene.diagnostics.map(({ id, message }, index) => <button key={index} type="button"
        onClick={() => onLocate(id)}>{message}</button>)}
    </div> : <p className="cad-muted">{scene.items.length ? '当前模型通过几何检查。' : '添加元件后开始检查。'}</p>}
    {routes.length > 0 && <><h3>水管 · {routes.length}</h3>
      <div className="cad-check-list">
        {routes.map(route => <button key={route.edge.id} type="button" onClick={() => onLocate(route.edge.id)}>
          {route.name}<span>{route.locked
            ? route.valid ? `已锁定 · ${mm(route.cutLength)}` : `锁定待复核 · 原裁管 ${mm(route.cutLength)}`
            : route.valid ? mm(route.cutLength) : '需调整'}
          {showBend && route.profile?.minBendRadius != null && ` · 最小弯曲半径 ${mm(route.profile.minBendRadius)}`}</span>
        </button>)}
      </div></>}
    {scene.wires.length > 0 && <><h3>电线 · {scene.wires.length}</h3>
      <div className="cad-check-list">
        {scene.wires.map(wire => <button key={wire.edge.id} type="button" onClick={() => onLocate(wire.edge.id)}>
          {wire.name}<span>{wire.waypoints.length ? '含路径点' : '自动走线'}</span>
        </button>)}
      </div></>}
  </div>
}
