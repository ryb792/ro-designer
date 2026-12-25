import React, { useEffect, useRef, useState } from 'react'
import { ReactFlowProvider, addEdge } from 'reactflow'
import { getComponents, simulate, listSchemes, saveScheme, loadScheme, deleteScheme, downloadReport } from './api.js'
import Palette from './Palette.jsx'
import Canvas from './Canvas.jsx'
import Inspector from './Inspector.jsx'
import Results, { ScenarioBar } from './Results.jsx'
import Bom from './Bom.jsx'

let uid = 100
const nid = () => `n${uid++}`

// 内置示例：典型五级有桶 RO 机（与 tests/test_typical.py 同一条水路）
function defaultGraph() {
  const N = (id, component_id, params, x, y) => ({
    id, type: 'comp', position: { x, y },
    data: { compId: component_id, params: { ...params } },
  })
  const nodes = [
    N('n1', 'inlet', { p_in: 2.5, tds_in: 300 }, 20, 130),
    N('n2', 'pp', {}, 150, 130),
    N('n3', 'udf', {}, 280, 130),
    N('n4', 'cto', {}, 410, 130),
    N('n5', 'low_switch', { p_off: 0.5, p_on: 0.8 }, 540, 130),
    N('n20', 'solenoid_inlet', {}, 670, 130),
    N('n6', 'pump', { h0: 8, q_work: 0.6, p_work: 5.0, current_a: 1.5 }, 800, 130),
    N('n7', 'ro_mem', { gpd: 75, p_test: 4.14, rejection: 97 }, 950, 120),
    N('n8', 'check_valve', {}, 1130, 220),
    N('n9', 'high_switch', { p_off: 2.5, p_on: 2.0 }, 1280, 220),
    N('n10', 'tee', {}, 1430, 215),
    N('n11', 'ball_valve', {}, 1580, 130),
    N('n12', 'tank', { mode: 'charging', p_now: 2.2 }, 1720, 120),
    N('n13', 't33', {}, 1580, 310),
    N('n14', 'faucet', { open_pct: 0 }, 1720, 310),
    N('n22', 'tee', {}, 1130, 400),
    N('n15', 'ratio_valve', {}, 1280, 400),
    N('n21', 'flush_kit', { current_a: 0.3 }, 1280, 510),
    N('n17', 'power', { max_a: 2.0 }, 30, 470),
    N('n16', 'controller', { action: 'make_water' }, 190, 470),
    N('n18', 'bracket', {}, 400, 470),
  ]
  const E = (s, sp, t, tp) => ({
    id: `e-${s}-${sp}-${t}-${tp}`,
    source: s, sourceHandle: sp, target: t, targetHandle: tp,
  })
  const water = [
    E('n1', 'out', 'n2', 'in'), E('n2', 'out', 'n3', 'in'), E('n3', 'out', 'n4', 'in'),
    E('n4', 'out', 'n5', 'in'), E('n5', 'out', 'n20', 'in'), E('n20', 'out', 'n6', 'in'),
    E('n6', 'out', 'n7', 'in'),
    E('n7', 'perm', 'n8', 'in'), E('n8', 'out', 'n9', 'in'), E('n9', 'out', 'n10', 'p1'),
    E('n10', 'p2', 'n11', 'in'), E('n11', 'out', 'n12', 'in'),
    E('n10', 'p3', 'n13', 'in'), E('n13', 'out', 'n14', 'in'),
    E('n7', 'conc', 'n22', 'p1'), E('n22', 'p2', 'n15', 'in'), E('n22', 'p3', 'n21', 'in'),
  ]
  const wires = [
    E('n17', 'e_plus', 'n16', 'dc_plus'),
    E('n16', 'dc_minus', 'n17', 'e_minus'),
    E('n16', 'o_pump_p', 'n5', 'e1'),
    E('n5', 'e2', 'n9', 'e1'),
    E('n9', 'e2', 'n6', 'e_plus'),
    E('n6', 'e_minus', 'n17', 'e_minus'),
    E('n16', 'o_inlet_p', 'n20', 'e_plus'),
    E('n20', 'e_minus', 'n17', 'e_minus'),
    E('n16', 'o_flush_p', 'n21', 'e_plus'),
    E('n21', 'e_minus', 'n17', 'e_minus'),
  ]
  const wiresSet = new Set(wires.map(w => w.id))
  const edges = [...water, ...wires.map(w => ({
    ...w, type: 'default',
    style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
    data: { elec: true },
  }))]
  void wiresSet
  return { nodes, edges }
}

function toGraphJson(nodes, edges) {
  return {
    nodes: nodes.map(n => ({
      id: n.id, component_id: n.data.compId, params: n.data.params,
      position: n.position,
    })),
    edges: edges.map(e => ({
      from_node: e.source, from_port: e.sourceHandle || 'out',
      to_node: e.target, to_port: e.targetHandle || 'in',
    })),
  }
}

export default function App() {
  const [lib, setLib] = useState(null)
  const [nodes, setNodes] = useState([])
  const [edges, setEdges] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [result, setResult] = useState(null)
  const [showResult, setShowResult] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [rightTab, setRightTab] = useState('params')
  const [schemes, setSchemes] = useState([])
  const [schemeName, setSchemeName] = useState('')
  const rfWrap = useRef(null)
  // 撤销/重做历史（只记录结构操作：添加/删除/连线/复制）
  const past = useRef([])
  const future = useRef([])
  const stateRef = useRef({ nodes: [], edges: [] })
  stateRef.current = { nodes, edges }

  function pushHistory() {
    // 删除节点会同时触发节点与连线的 remove 回调（两次 pushHistory）：
    // 快照与栈顶相同则去重，避免出现"中间态快照"让第一次 Ctrl+Z 看起来无效
    const snap = JSON.parse(JSON.stringify(stateRef.current))
    const top = past.current[past.current.length - 1]
    if (top && JSON.stringify(top) === JSON.stringify(snap)) return
    past.current = [...past.current.slice(-49), snap]
    future.current = []
  }
  function undo() {
    if (!past.current.length) return
    const prev = past.current.pop()
    future.current = [...future.current, JSON.parse(JSON.stringify(stateRef.current))]
    setNodes(prev.nodes); setEdges(prev.edges)
    setSelectedId(null)
  }
  function redo() {
    if (!future.current.length) return
    const nxt = future.current.pop()
    past.current = [...past.current, JSON.parse(JSON.stringify(stateRef.current))]
    setNodes(nxt.nodes); setEdges(nxt.edges)
    setSelectedId(null)
  }

  useEffect(() => {
    getComponents().then(L => {
      // 分类颜色注入
      const catColor = Object.fromEntries(L.categories.map(c => [c.id, c.color]))
      L.components.forEach(c => { c._catColor = catColor[c.category] })
      setLib(L)
      // 载入默认示例
      const g = defaultGraph()
      g.nodes.forEach(n => { n.data.compDef = L.components.find(c => c.id === n.data.compId) })
      setNodes(g.nodes)
      setEdges(g.edges)
    }).catch(e => setErr(`加载元件库失败：${e.message}`))
    refreshSchemes()
  }, [])

  function refreshSchemes() { listSchemes().then(setSchemes).catch(() => {}) }

  // ---- 自动保存 ----
  // 方案名经 ref 镜像：在输入框打字不触发保存（effect 只盯画布内容），
  // 纯写文件副作用，不 pushHistory、不改画布状态 → 不影响撤销/重做
  const schemeNameRef = useRef('')
  useEffect(() => { schemeNameRef.current = schemeName }, [schemeName])
  const lastSavedRef = useRef('')
  const [saveNote, setSaveNote] = useState('')

  useEffect(() => {
    const t = setTimeout(async () => {
      const name = schemeNameRef.current.trim()
      if (!name || nodes.length === 0) return
      try {
        const payload = { graph: toGraphJson(nodes, edges), result }
        const key = JSON.stringify(payload)
        if (key === lastSavedRef.current) return   // 内容没变不重复写盘
        await saveScheme(name, payload)
        lastSavedRef.current = key
        setSaveNote(`已自动保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`)
        refreshSchemes()
      } catch { /* 自动保存失败静默，不打断操作；手动保存时会报错 */ }
    }, 2500)
    return () => clearTimeout(t)
  }, [nodes, edges, result])

  const selectedNode = nodes.find(n => n.id === selectedId)
  // 多选（框选/Shift 点选）：React Flow 把 selected 标记写回 nodes，直接派生
  const selNodes = nodes.filter(n => n.selected)

  function deleteMulti() {
    const ids = new Set(selNodes.map(n => n.id))
    if (ids.size === 0) return
    pushHistory()
    setNodes(nds => nds.filter(n => !ids.has(n.id)))
    setEdges(eds => eds.filter(e => !ids.has(e.source) && !ids.has(e.target)))
    setSelectedId(null)
  }

  function updateSelectedParam(key, value) {
    setNodes(nds => nds.map(n => n.id === selectedId
      ? { ...n, data: { ...n.data, params: { ...n.data.params, [key]: value } } } : n))
  }

  function addComponent(compId, pos) {
    const def = lib.components.find(c => c.id === compId)
    if (!def) return
    const params = {}
    def.params.forEach(p => { params[p.key] = p.default })
    const node = {
      id: nid(), type: 'comp',
      position: pos || { x: 100 + Math.random() * 300, y: 100 + Math.random() * 200 },
      data: { compId, params, compDef: def },
    }
    pushHistory()
    setNodes(nds => [...nds, node])
    setSelectedId(node.id)
    setRightTab('params')
  }

  function isElecPort(nodeId, portId) {
    const n = nodes.find(nn => nn.id === nodeId)
    if (!n?.data?.compDef) return false
    const pd = (n.data.compDef.ports || []).find(p => p.id === (portId || ''))
    return !!(pd && pd.elec)
  }

  function dirOf(nodeId, portId) {
    const n = nodes.find(nn => nn.id === nodeId)
    const pd = n?.data?.compDef?.ports?.find(p => p.id === (portId || ''))
    return pd?.dir || 'any'
  }

  function portOccupied(nodeId, portId) {
    const sid = `${nodeId}:${portId || ''}`
    return edges.some(e =>
      `${e.source}:${e.sourceHandle || ''}` === sid ||
      `${e.target}:${e.targetHandle || ''}` === sid)
  }

  function onConnect(conn) {
    const sElec = isElecPort(conn.source, conn.sourceHandle)
    const tElec = isElecPort(conn.target, conn.targetHandle)
    if (sElec !== tElec) {
      setErr('水路端口不能接电线，电气端子不能接水管'); return
    }
    const sDir = dirOf(conn.source, conn.sourceHandle)
    const tDir = dirOf(conn.target, conn.targetHandle)
    if ((sDir !== 'any' && sDir !== 'out') || (tDir !== 'any' && tDir !== 'in')) {
      setErr('连接方向不对：请从「出」端口拉到「入」端口（如泵出水→膜进水、电源+→电脑板+）；反向连接会被拒绝')
      return
    }
    // 一对一：每个端口最多一条线（电源负极是汇流点，例外允许多连）
    const srcComp = nodes.find(nn => nn.id === conn.source)?.data?.compId
    const tgtComp = nodes.find(nn => nn.id === conn.target)?.data?.compId
    const isNegBus = (srcComp === 'power' && conn.sourceHandle === 'e_minus') ||
                     (tgtComp === 'power' && conn.targetHandle === 'e_minus')
    if (!isNegBus && (portOccupied(conn.source, conn.sourceHandle) ||
                      portOccupied(conn.target, conn.targetHandle))) {
      setErr('该端口已有一条连线（端口一对一）：先删掉原有连线再接新线')
      return
    }
    pushHistory()
    setEdges(eds => addEdge({
      ...conn,
      id: `e-${conn.source}-${conn.sourceHandle || 'x'}-${conn.target}-${conn.targetHandle || 'x'}`,
      type: 'default',
      ...(sElec ? { style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
                   data: { elec: true } } : {}),
    }, eds))
  }

  function deleteSelected() {
    if (!selectedId) return
    pushHistory()
    setNodes(nds => nds.filter(n => n.id !== selectedId))
    setEdges(eds => eds.filter(e => e.source !== selectedId && e.target !== selectedId))
    setSelectedId(null)
  }

  function duplicateSelected() {
    const src = nodes.find(n => n.id === selectedId)
    if (!src) return
    pushHistory()
    const copy = {
      ...JSON.parse(JSON.stringify(src)),
      id: nid(),
      position: { x: src.position.x + 40, y: src.position.y + 40 },
    }
    setNodes(nds => [...nds, copy])
    setSelectedId(copy.id)
  }

  async function runSim() {
    setBusy(true); setErr('')
    try {
      const r = await simulate(toGraphJson(nodes, edges))
      setResult(r)
      setShowResult(true)
      setRightTab('results')
    } catch (e) {
      setErr(`仿真请求失败：${e.message}`)
    } finally {
      setBusy(false)
    }
  }

  async function doSave() {
    const name = schemeName.trim() || `方案-${new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
    try {
      await saveScheme(name, { graph: toGraphJson(nodes, edges), result })
      setSchemeName(name)   // 保留名字：下次保存 = 同名覆盖
      refreshSchemes()
      setSaveNote(`已保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`)
      setErr('')
    } catch (e) { setErr(`保存失败：${e.message}`) }
  }

  async function doDeleteCurrent() {
    const name = schemeName.trim()
    if (!name) { setErr('没有可删除的方案：请先在方案名框填入要删除的方案名（载入方案会自动回填）'); return }
    if (!window.confirm(`确定删除方案「${name}」？保存文件将被移除，不可恢复。`)) return
    try {
      await deleteScheme(name)
      setSchemeName(''); setSaveNote('')
      refreshSchemes(); setErr('')
    } catch (e) { setErr(`删除失败：${e.message}`) }
  }

  async function doLoad(name) {
    try {
      const data = await loadScheme(name)
      const L = lib
      const nds = data.graph.nodes.map(n => ({
        id: n.id, type: 'comp', position: n.position || { x: 100, y: 100 },
        data: { compId: n.component_id, params: n.params || {}, compDef: L.components.find(c => c.id === n.component_id) },
      })).filter(n => n.data.compDef)
      setNodes(nds)
      setEdges((data.graph.edges || []).map(e => {
        const sn = nds.find(n => n.id === e.from_node)
        const tn = nds.find(n => n.id === e.to_node)
        const isE = (n, pid) => {
          const pd = n?.data?.compDef?.ports?.find(p => p.id === (pid || ''))
          return !!(pd && pd.elec)
        }
        const elec = isE(sn, e.from_port) && isE(tn, e.to_port)
        return {
          id: `e-${e.from_node}-${e.from_port}-${e.to_node}-${e.to_port}`,
          source: e.from_node, sourceHandle: e.from_port,
          target: e.to_node, targetHandle: e.to_port,
          type: 'default',
          ...(elec ? { style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
                       data: { elec: true } } : {}),
        }
      }))
      setResult(null); setSelectedId(null)
      setSchemeName(name)   // 回填方案名：后续修改 + 保存 = 覆盖原方案；自动保存也落到同一文件
    } catch (e) { setErr(`读取方案失败：${e.message}`) }
  }

  async function doReport() {
    setBusy(true)
    try {
      const title = schemeName.trim() || '净水器设计方案'
      await downloadReport(
        { title, graph: toGraphJson(nodes, edges), result, lib_version: lib.version },
        `${title}.pdf`)
      setErr('')
    } catch (e) { setErr(`报告导出失败：${e.message}`) }
    finally { setBusy(false) }
  }

  // ---------- 键盘操作 ----------
  useEffect(() => {
    function isInput(t) {
      return t instanceof HTMLElement && (
        t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' || t.isContentEditable)
    }
    function onKey(ev) {
      const mod = ev.ctrlKey || ev.metaKey
      const k = ev.key.toLowerCase()
      // 输入框内：Ctrl+S 仍保存方案，其余键留给输入框（文本撤销/删除字符）
      if (isInput(ev.target)) {
        if (mod && k === 's') { ev.preventDefault(); doSave() }
        return
      }
      if (mod && k === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return }
      if (mod && k === 'y') { ev.preventDefault(); redo(); return }
      if (mod && k === 'd') { ev.preventDefault(); duplicateSelected(); return }
      if (mod && k === 's') { ev.preventDefault(); doSave(); return }
      if (ev.key === 'Escape') {
        setSelectedId(null)
        setNodes(nds => nds.map(n => n.selected ? { ...n, selected: false } : n))
        setEdges(eds => eds.map(e => e.selected ? { ...e, selected: false } : e))
        return
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(ev.key)
          && (selectedId || selNodes.length > 1)) {
        ev.preventDefault()
        const step = ev.shiftKey ? 1 : 10
        const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0
        const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0
        // 多选整体微移；单选仍走 selectedId
        const ids = new Set(selNodes.length > 1 ? selNodes.map(n => n.id) : [selectedId])
        setNodes(nds => nds.map(n => ids.has(n.id)
          ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!lib) {
    return <div className="loading">{err || '加载元件库…'}</div>
  }

  // 新建空白方案：纳入撤销历史（误点可 Ctrl+Z 恢复），全部状态复位
  function newBlank() {
    pushHistory()
    setNodes([]); setEdges([]); setResult(null)
    setSelectedId(null); setSchemeName(''); setErr('')
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>🚰 净水器设计器</h1>
        <span className="muted">家用 RO · 稳态水力仿真 · DIY 配件库</span>
        <div className="topbar-actions">
          <button className="new-blank" title="新建空白方案（可 Ctrl+Z 恢复当前画布）"
                  onClick={newBlank}>＋ 新建空白</button>
          <button title="撤销 (Ctrl+Z)" onClick={undo}>↩</button>
          <button title="重做 (Ctrl+Y)" onClick={redo}>↪</button>
          <input className="scheme-input" placeholder="方案名…"
                 value={schemeName}
                 onChange={e => setSchemeName(e.target.value)} />
          <span className="save-status" title="画布改动 2.5 秒后自动保存到当前方案名（不影响撤销）">
            {saveNote || (schemeName.trim() ? '自动保存开启' : '')}
          </span>
          <button onClick={doSave} title="保存方案 (Ctrl+S)——同名覆盖，修改后保存即更新">保存</button>
          <button className="danger" title="删除当前方案名对应的保存文件（不可恢复）"
                  disabled={!schemeName.trim()} onClick={doDeleteCurrent}>🗑</button>
          <select value="" onChange={e => e.target.value && doLoad(e.target.value)}>
            <option value="">载入方案…</option>
            {schemes.map(s => <option key={s.name} value={s.name}>
              {s.name}（{s.saved_at}）</option>)}
          </select>
          <button onClick={doReport} disabled={busy}>导出 PDF 报告</button>
        </div>
      </header>

      {err && <div className="err-banner" onClick={() => setErr('')}>{err}（点击关闭）</div>}

      <div className="main">
        <Palette lib={lib} onAdd={id => addComponent(id, null)} />

        <div className="canvas-col">
          <ScenarioBar nodes={nodes} setNodes={setNodes} onRun={runSim} busy={busy} />
          <div className="canvas-wrap" ref={rfWrap}>
            <ReactFlowProvider>
              <Canvas
                nodes={nodes} edges={edges}
                setNodes={setNodes} setEdges={setEdges}
                onDrop={addComponent} onConnect={onConnect}
                onSelect={id => { setSelectedId(id); if (id) setRightTab('params') }}
                result={result} showResult={showResult}
                onDeleteNodes={pushHistory}
              />
            </ReactFlowProvider>
            <label className="overlay-toggle">
              <input type="checkbox" checked={showResult}
                     onChange={e => setShowResult(e.target.checked)} />
              画布上显示结果徽标
            </label>
          </div>
        </div>

        <aside className="rightbar">
          <div className="rtabs">
            {[['params', '参数'], ['results', '结果'], ['bom', 'BOM']].map(([t, label]) => (
              <button key={t} className={rightTab === t ? 'active' : ''}
                      onClick={() => setRightTab(t)}>{label}</button>
            ))}
          </div>
          {rightTab === 'params' && selNodes.length > 1 && (
            <div className="multi-panel">
              <div className="insp-name">已选 {selNodes.length} 个元件</div>
              <div className="insp-desc">整体拖动移动位置；Backspace 一次删除全部（可 Ctrl+Z 撤销）；Ctrl+点选可增减。</div>
              <div className="insp-actions">
                <button className="danger" onClick={deleteMulti}>删除选中（{selNodes.length}）</button>
              </div>
            </div>
          )}
          {rightTab === 'params' && selNodes.length <= 1 && (
            <Inspector
              compDef={selectedNode?.data.compDef}
              params={selectedNode?.data.params}
              onChange={updateSelectedParam}
              onDelete={deleteSelected}
              onDuplicate={duplicateSelected}
            />
          )}
          {rightTab === 'results' && (
            <Results result={result} graph={toGraphJson(nodes, edges)} lib={lib} nodes={nodes} />
          )}
          {rightTab === 'bom' && <Bom nodes={nodes} lib={lib} />}
        </aside>
      </div>
    </div>
  )
}
