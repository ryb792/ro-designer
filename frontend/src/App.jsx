import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlowProvider, addEdge } from 'reactflow'
import { getComponents, simulate, simulateDynamic, cancelDynamic, listSchemes, saveScheme, loadScheme, deleteScheme, downloadDesignFiles, evaluateCalibration } from './api.js'
import { deleteComponentModel, getComponentModels, saveComponentModels } from './api.js'
import { captureAssemblyViews } from './assemblyCapture.js'
import { captureSchematicViews } from './schematicCapture.js'
import { buildAssembly, edgeId, lockedAssemblyComponentIds, makeAssembly, simulationGraph, suggestPlacement, utilityConnectionPlacement } from './assembly.js'
import AssemblyPanel, { AssemblyChecks } from './AssemblyPanel.jsx'
import AssemblyViewport from './AssemblyViewport.jsx'
import { defaultGraph } from './defaultGraph.js'
import { cutExport, exportAssemblyDetails, materialCsv, needsViews, parseDesignFile,
  SCHEMATIC_VIEWS, schematicViewNodes } from './designExport.js'
import ExportDialog from './ExportDialog.jsx'
import Palette from './Palette.jsx'
import Canvas from './Canvas.jsx'
import Inspector from './Inspector.jsx'
import Results, { ScenarioBar } from './Results.jsx'
import DynamicSimulation from './DynamicSimulation.jsx'
import SimulationHistory from './SimulationHistory.jsx'
import { newSimulationRun, restoreSimulationRuns, sameSimulationGraph } from './simulationHistory.js'
import Bom, { partsList } from './Bom.jsx'
import { isEditorField, shortcutFor } from './shortcuts.js'
import CalibrationCenter from './CalibrationCenter.jsx'
import ComponentModelLibrary from './ComponentModelLibrary.jsx'
import WorkbenchDialog from './WorkbenchDialog.jsx'
import AutoAssemblyDialog from './AutoAssemblyDialog.jsx'
import SchematicArrangeDialog from './SchematicArrangeDialog.jsx'
import WaterPlayback from './WaterPlayback.jsx'
import { EMPTY_CALIBRATION, applyCalibration, calibrationMatches, restoreCalibration, undoCalibration } from './calibrationProject.js'
import { suggestSchematicPosition } from './schematicLayout.js'
import { playableSimulationRun } from './schematicPlayback.js'
import { terminalUsage } from './electricalConnections.js'
import WireCircuitLegend from './WireCircuitLegend.jsx'
import './assembly.css'

const empty = { nodes: [], edges: [], assembly: makeAssembly([]) }
const electricalStyle = { stroke: '#c78626', strokeWidth: 2, strokeDasharray: '6 4' }

function portDef(node, portId) {
  return node?.data.compDef?.ports?.find(port => port.id === portId)
}

function connection(source, sourceHandle, target, targetHandle, elec) {
  return { id: edgeId(source, sourceHandle, target, targetHandle), source, sourceHandle, target, targetHandle,
    type: 'default', ...(elec ? { style: electricalStyle, data: { elec: true } } : {}) }
}

function fromGraph(graph, lib, sample = false) {
  const defs = new Map(lib.components.map(component => [component.id, component]))
  const nodes = graph.nodes.map(node => ({
    id: node.id, type: 'comp', position: node.position || { x: 100, y: 100 },
    ...(node.schematic_pinned === true ? { schematicPinned: true } : {}),
    data: { compId: node.component_id, params: node.params || {}, compDef: defs.get(node.component_id) },
  })).filter(node => node.data.compDef)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const edges = (graph.edges || []).filter(edge => byId.has(edge.from_node) && byId.has(edge.to_node)).map(edge => {
    const electric = portDef(byId.get(edge.from_node), edge.from_port)?.elec
      && portDef(byId.get(edge.to_node), edge.to_port)?.elec
    return connection(edge.from_node, edge.from_port, edge.to_node, edge.to_port, electric)
  })
  const assembly = makeAssembly(nodes, sample, graph.assembly)
  const validEdges = new Set(edges.map(edge => edge.id))
  assembly.tubes = Object.fromEntries(Object.entries(assembly.tubes).filter(([id]) => validEdges.has(id)))
  assembly.wires = Object.fromEntries(Object.entries(assembly.wires).filter(([id]) => validEdges.has(id)))
  if (assembly.routeOrder) assembly.routeOrder = assembly.routeOrder.filter(id => validEdges.has(id))
  return { nodes, edges, assembly }
}

function graphJson({ nodes, edges, assembly }) {
  return {
    nodes: nodes.map(node => ({ id: node.id, component_id: node.data.compId, params: node.data.params,
      position: node.position, ...(node.schematicPinned ? { schematic_pinned: true } : {}) })),
    edges: edges.map(edge => ({ from_node: edge.source, from_port: edge.sourceHandle,
      to_node: edge.target, to_port: edge.targetHandle })),
    ...(assembly ? { assembly } : {}),
  }
}

function schemeDocument(project, runs) {
  return { graph: graphJson(project), simulation_runs: runs,
    ...(project.calibration ? { calibration: project.calibration } : {}) }
}

function makeSample(lib) {
  return fromGraph(graphJson(defaultGraph()), lib, true)
}

function tidy(project) {
  const ids = new Set(project.nodes.map(node => node.id))
  const edges = project.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))
  const order = project.assembly.routeOrder
  const edgeIds = new Set(edges.map(edge => edge.id))
  if (edges.length === project.edges.length && Object.keys(project.assembly.placements).every(id => ids.has(id))
    && (!order || order.every(id => edgeIds.has(id)))) return project
  return { ...project, edges, assembly: { ...project.assembly,
    placements: Object.fromEntries(Object.entries(project.assembly.placements).filter(([id]) => ids.has(id))),
    tubes: Object.fromEntries(Object.entries(project.assembly.tubes).filter(([id]) => edgeIds.has(id))),
    wires: Object.fromEntries(Object.entries(project.assembly.wires).filter(([id]) => edgeIds.has(id))),
    ...(order ? { routeOrder: order.filter(id => edgeIds.has(id)) } : {}),
  } }
}

const decimal = value => Math.round(value * 1000) / 1000
const controls = [['select', '选择', 'Escape'], ['move', '移动', 'M'], ['rotate', '旋转', 'R'], ['connect', '接管', 'C']]

function clearSchematicSelection(project) {
  if (!project.nodes.some(node => node.selected) && !project.edges.some(edge => edge.selected)) return project
  return { ...project, nodes: project.nodes.map(node => node.selected ? { ...node, selected: false } : node),
    edges: project.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }
}

export default function App() {
  const [lib, setLib] = useState(null)
  const [project, setProject] = useState(empty)
  const [selection, setSelection] = useState(null)
  const [firstPort, setFirstPort] = useState(null)
  const [schematicCancelCount, setSchematicCancelCount] = useState(0)
  const [schematicArrangeCount, setSchematicArrangeCount] = useState(0)
  const [schematicArrangeProject, setSchematicArrangeProject] = useState(null)
  const [schematicMap, setSchematicMap] = useState(false)
  const [workPoint, setWorkPoint] = useState(null)
  const [mode, setMode] = useState('select')
  const [layout, setLayout] = useState('3d')
  const activeLayout = useRef('3d')
  const [view, setView] = useState(null)
  const [snap, setSnap] = useState(true)
  const [showFlow, setShowFlow] = useState(true)
  const [lineVisibility, setLineVisibility] = useState({
    '2d': { water: true, electrical: true }, '3d': { water: true, electrical: false },
  })
  const { water: showWater, electrical: showWires } = lineVisibility[layout]
  const [tab, setTab] = useState('params')
  const [busy, setBusy] = useState(false)
  const [simulationMode, setSimulationMode] = useState('steady')
  const [dynamicRun, setDynamicRun] = useState(null)
  const [simulationRuns, setSimulationRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState('')
  const runsRef = useRef([])
  const projectScope = useRef(0)
  const [dynamicBusy, setDynamicBusy] = useState(false)
  const dynamicRunId = useRef(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [autoAssemblyProject, setAutoAssemblyProject] = useState(null)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelTargetId, setModelTargetId] = useState('')
  const [modelCatalog, setModelCatalog] = useState(null)
  const [modelLoadError, setModelLoadError] = useState('')
  const calibrationBasis = useRef(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [schemes, setSchemes] = useState([])
  const [schemeName, setSchemeName] = useState('')
  const [activeName, setActiveName] = useState('')
  const schemeNames = useRef(null)
  schemeNames.current = { activeName, schemeName }
  const [saveNote, setSaveNote] = useState('')
  const projectRef = useRef(empty)
  const cameraViewRef = useRef(null)
  const importInput = useRef(null)
  const savedRef = useRef(null)
  const saves = useRef(Promise.resolve())
  const loadIndex = useRef(0)
  const past = useRef([])
  const future = useRef([])
  const { nodes, edges, assembly } = project
  const scene = useMemo(() => buildAssembly(nodes, edges, assembly), [nodes, edges, assembly])
  const graph = useMemo(() => graphJson(project), [project])
  const expanded = useMemo(() => simulationGraph(graph, scene.routes), [graph, scene])
  const analysisGraph = layout === '3d' ? expanded : graph
  const selectedNode = selection?.kind === 'component' ? nodes.find(node => node.id === selection.id) : null
  const modelTarget = nodes.find(node => node.id === modelTargetId)
  const selectedItem = scene.byId[selectedNode?.id]
  const selectedTube = selection?.kind === 'tube' ? scene.routes[selection.id] : null
  const selectedWire = selection?.kind === 'wire' ? scene.wires.find(wire => wire.edge.id === selection.id) : null
  const selectedRoute = selectedTube || selectedWire
  const routeGroup = selectedWire ? 'wires' : 'tubes'
  const terminalCounts = useMemo(() => terminalUsage(edges), [edges])
  const controlContext = { nodes, placements: assembly.placements, nodeId: selectedNode?.id,
    terminalUsage: terminalCounts.get(selectedNode?.id) }
  const payload = useMemo(() => schemeDocument(project, simulationRuns), [project, simulationRuns])
  const payloadKey = useMemo(() => JSON.stringify(payload), [payload])
  const selectedRun = simulationRuns.find(run => run.id === selectedRunId)
  const playback = useMemo(() => playableSimulationRun(simulationRuns, selectedRunId, graph, expanded),
    [simulationRuns, selectedRunId, graph, expanded])

  function updateProject(next) {
    projectRef.current = next
    setProject(next)
  }

  function commit(change, history = true, invalidate = true) {
    const before = projectRef.current
    const next = tidy(change(before))
    if (next === before) return
    if (history) pushHistory()
    updateProject(next)
    if (invalidate) setResult(null)
  }

  function pushHistory() {
    const before = projectRef.current
    if (past.current.at(-1) === before) return
    past.current = [...past.current.slice(-49), before]
    future.current = []
  }

  function restore(from, to) {
    if (!from.current.length) return
    to.current.push(projectRef.current)
    updateProject(clearSchematicSelection(from.current.pop()))
    setSelection(null)
    setFirstPort(null)
    setWorkPoint(null)
    setResult(null)
  }

  async function refreshSchemes() {
    try { setSchemes(await listSchemes()) } catch { /* the save action reports API errors */ }
  }

  useEffect(() => {
    getComponents().then(data => {
      const colors = new Map(data.categories.map(category => [category.id, category.color]))
      data.components.forEach(component => { component._catColor = colors.get(component.category) })
      updateProject(makeSample(data))
      setLib(data)
    }).catch(reason => setError(`元件库加载失败：${reason.message}`))
    refreshSchemes()
  }, [])

  function enqueueSave(name, data) {
    const pending = saves.current.catch(() => {}).then(() => saveScheme(name, data))
    saves.current = pending
    return pending
  }

  function storeSimulationRuns(next) {
    runsRef.current = next
    setSimulationRuns(next)
    const { activeName: savedName, schemeName: entered } = schemeNames.current
    if (!savedName || savedName !== entered.trim()) return
    const scope = projectScope.current
    const data = schemeDocument(projectRef.current, next)
    enqueueSave(savedName, data).then(() => {
      if (scope !== projectScope.current || schemeNames.current.activeName !== savedName) return
      savedRef.current = JSON.stringify(data)
      if (runsRef.current === next) setSaveNote('仿真历史已保存')
    }).catch(reason => {
      if (scope === projectScope.current && schemeNames.current.activeName === savedName) {
        setError(`仿真历史保存失败：${reason.message}`)
      }
    })
  }

  function selectSimulationRun(id) {
    setSelectedRunId(id)
    const run = runsRef.current.find(entry => entry.id === id)
    if (run) setSimulationMode(run.kind)
  }

  function switchSimulationMode(kind) {
    setSimulationMode(kind)
    setSelectedRunId(runsRef.current.find(run => run.kind === kind)?.id || '')
  }

  function renameSimulationRun(id, name) {
    storeSimulationRuns(runsRef.current.map(run => run.id === id ? { ...run, name } : run))
  }

  function recordSimulation({ id = crypto.randomUUID(), ...record }) {
    const run = newSimulationRun({ id, ...record, history: runsRef.current })
    storeSimulationRuns([run, ...runsRef.current])
    return run
  }

  function flushNamedScheme() {
    const current = schemeDocument(projectRef.current, runsRef.current)
    const key = JSON.stringify(current)
    if (!activeName || activeName !== schemeName.trim() || savedRef.current === key) return saves.current.catch(() => {})
    return enqueueSave(activeName, current).then(() => {
      savedRef.current = key
    })
  }

  useEffect(() => {
    if (!activeName || activeName !== schemeName.trim() || savedRef.current === payloadKey) return undefined
    const ticket = loadIndex.current
    const timer = setTimeout(() => {
      if (ticket !== loadIndex.current || savedRef.current === payloadKey) return
      enqueueSave(activeName, payload).then(() => {
        if (ticket !== loadIndex.current) return
        savedRef.current = payloadKey
        setSaveNote('已自动保存')
        refreshSchemes()
      }).catch(() => { if (ticket === loadIndex.current) setSaveNote('自动保存失败') })
    }, 1700)
    return () => clearTimeout(timer)
  }, [activeName, schemeName, payload, payloadKey])

  function select(value) {
    setSelection(value)
    if (value?.kind === 'wire' && !showWires) setLineLayer('electrical', true)
    if (value?.kind === 'tube' && !showWater) setLineLayer('water', true)
    setWorkPoint(null)
    if (value) setTab('params')
    if (!value && firstPort) setFirstPort(null)
  }

  function setLineLayer(key, visible) {
    setLineVisibility(previous => ({ ...previous, [layout]: { ...previous[layout], [key]: visible } }))
    if (visible) return
    const electrical = key === 'electrical'
    if (selection?.kind === (electrical ? 'wire' : 'tube')) select(null)
    if (mode === 'connect' && firstPort?.medium === (electrical ? 'electric' : 'water')) setFirstPort(null)
    if (layout === '2d' && edges.some(edge => edge.selected && Boolean(edge.data?.elec) === electrical)) {
      commit(before => ({ ...before, edges: before.edges.map(edge => edge.selected && Boolean(edge.data?.elec) === electrical
        ? { ...edge, selected: false } : edge) }), false, false)
    }
  }

  function changeMode(value) {
    setMode(value)
    setFirstPort(null)
    setWorkPoint(null)
    setError('')
  }

  function changePlacement(id, values) {
    commit(before => ({ ...before, assembly: { ...before.assembly, placements: {
      ...before.assembly.placements, [id]: { ...before.assembly.placements[id], ...values },
    } } }))
  }

  function changeSettings(group, id, settings) {
    commit(before => ({ ...before, assembly: { ...before.assembly,
      [group]: { ...before.assembly[group], [id]: settings },
    } }))
  }

  function addComponent(type, position3d = null, position2d = null, duplicate = null) {
    const definition = lib?.components.find(component => component.id === type)
    if (!definition) return
    const id = `n-${crypto.randomUUID()}`
    const placementSource = duplicate && assembly.placements[duplicate.id]
    const params = duplicate ? { ...duplicate.data.params } : Object.fromEntries(definition.params.map(param => [param.key, param.default]))
    const position = position2d && !duplicate ? position2d : suggestSchematicPosition(nodes, definition, position2d || undefined)
    const node = { id, type: 'comp', selected: layout === '2d', position,
      data: { compId: type, params, compDef: definition } }
    const utility = !position3d && !placementSource ? utilityConnectionPlacement(type, params, {}, assembly.cabinet) : null
    const value = placementSource ? { ...structuredClone(placementSource), name: '', position: placementSource.position.map((axis, index) => axis + (index === 0 ? 35 : 0)) }
      : { position: (position3d || utility?.position || suggestPlacement(type, params, assembly.cabinet, scene.items)).map(axis => snap ? Math.round(axis / 5) * 5 : decimal(axis)),
        rotation: utility?.rotation || [0, 0, 0], dimensions: {}, name: '', mount: type === 'faucet' ? 'countertop' : 'free' }
    if (placementSource) delete value.pinned
    commit(before => {
      const base = layout === '2d' ? clearSchematicSelection(before) : before
      return { ...base, nodes: [...base.nodes, node], assembly: { ...base.assembly,
        placements: { ...base.assembly.placements, [id]: value },
      } }
    })
    select({ kind: 'component', id })
    if (layout === '3d') changeMode('move')
  }

  function duplicateSelected() {
    if (!selectedNode) return
    const { x, y } = selectedNode.position
    addComponent(selectedNode.data.compId, null, { x: x + 40, y: y + 40 }, selectedNode)
  }

  function applySchematicArrangement(candidate, pinned) {
    const current = projectRef.current
    const basis = schematicArrangeProject
    if (!sameSimulationGraph(graphJson(basis), graphJson(current)) || basis.nodes.some((node, index) => {
      const latest = current.nodes[index]
      return node.position.x !== latest.position.x || node.position.y !== latest.position.y ||
        Boolean(node.schematicPinned) !== Boolean(latest.schematicPinned)
    })) throw new Error('方案已调整，请重新打开整理预览。')
    const arranged = new Map(candidate.map(node => [node.id, node.position]))
    commit(before => clearSchematicSelection({ ...before, nodes: before.nodes.map(node => ({
      ...node, position: arranged.get(node.id), schematicPinned: pinned.has(node.id),
    })) }), true, false)
    setSchematicArrangeProject(null)
    setSelection(null)
    setSchematicCancelCount(count => count + 1)
    setSchematicArrangeCount(count => count + 1)
  }

  function setNodes(update) {
    const before = projectRef.current.nodes
    const next = typeof update === 'function' ? update(before) : update
    const changed = next.length !== before.length || next.some((node, i) => node.data !== before[i]?.data)
    commit(project => ({ ...project, nodes: next }), changed && next.length === before.length, changed)
  }

  function setEdges(update) {
    commit(before => {
      const next = typeof update === 'function' ? update(before.edges) : update
      if (next.length === before.edges.length) return { ...before, edges: next }
      const ids = new Set(next.map(edge => edge.id))
      return { ...before, edges: next, assembly: { ...before.assembly,
        tubes: Object.fromEntries(Object.entries(before.assembly.tubes).filter(([id]) => ids.has(id))),
        wires: Object.fromEntries(Object.entries(before.assembly.wires).filter(([id]) => ids.has(id))),
      } }
    }, false)
  }

  function updateParam(key, value) {
    if (!selectedNode) return
    commit(before => ({ ...before, nodes: before.nodes.map(node => node.id === selectedNode.id
      ? { ...node, data: { ...node.data, params: { ...node.data.params, [key]: value } } } : node) }))
  }

  function connect(candidate, reverseAllowed = false) {
    const state = projectRef.current
    const source = state.nodes.find(node => node.id === candidate.source)
    const target = state.nodes.find(node => node.id === candidate.target)
    const a = portDef(source, candidate.sourceHandle)
    const b = portDef(target, candidate.targetHandle)
    if (!a || !b) { setError('请选择有效的元件端口'); return null }
    if (!!a.elec !== !!b.elec) { setError('水路端口与电气端子不能连接'); return null }
    if (a.elec) {
      if (source.id === target.id && a.id === b.id) { setError('请选择两个不同的电气端子'); return null }
      const edge = connection(source.id, a.id, target.id, b.id, true)
      const reversed = edgeId(target.id, b.id, source.id, a.id)
      if (state.edges.some(existing => existing.id === edge.id || existing.id === reversed)) {
        setError('这两个端子已直接连线')
        return null
      }
      commit(before => ({ ...before, edges: addEdge(edge, before.edges) }))
      setError('')
      return edge
    }
    if (source.id === target.id) { setError('请在两个元件之间连接水口'); return null }
    const direction = (start, end) => (start.dir || 'any') !== 'in' && (end.dir || 'any') !== 'out'
    let edge = connection(source.id, a.id, target.id, b.id, a.elec)
    if (!direction(a, b)) {
      if (!reverseAllowed || !direction(b, a)) { setError('请连接一个出口与一个入口'); return null }
      edge = connection(target.id, b.id, source.id, a.id, a.elec)
    }
    function occupied(node, port) {
      return state.edges.some(existing => (existing.source === node.id && existing.sourceHandle === port.id)
        || (existing.target === node.id && existing.targetHandle === port.id))
    }
    if (state.edges.some(existing => existing.id === edge.id) || occupied(source, a) || occupied(target, b)) {
      setError('有端口已连接，请先移除原连线')
      return null
    }
    commit(before => ({ ...before, edges: addEdge(edge, before.edges) }))
    setError('')
    return edge
  }

  function onPort(port) {
    if (mode !== 'connect' || !firstPort) {
      setMode('connect')
      setFirstPort(port)
      setError('')
      return
    }
    if (firstPort.componentId === port.componentId && firstPort.id === port.id) {
      setFirstPort(null)
      return
    }
    const edge = connect({ source: firstPort.componentId, sourceHandle: firstPort.id,
      target: port.componentId, targetHandle: port.id }, true)
    if (edge) {
      setFirstPort(null)
      select({ kind: edge.data?.elec ? 'wire' : 'tube', id: edge.id })
    }
  }

  function deleteSelected() {
    const selectedNodes = new Set(layout === '2d' ? nodes.filter(node => node.selected).map(node => node.id) : [])
    const selectedEdges = new Set(layout === '2d' ? edges.filter(edge => edge.selected).map(edge => edge.id) : [])
    if (selectedNode && (layout === '3d' || (!selectedNodes.size && !selectedEdges.size))) selectedNodes.add(selectedNode.id)
    if (selection?.kind === 'tube' || selection?.kind === 'wire') selectedEdges.add(selection.id)
    if (!selectedNodes.size && !selectedEdges.size) return
    commit(before => ({ ...before, nodes: before.nodes.filter(node => !selectedNodes.has(node.id)),
      edges: before.edges.filter(edge => !selectedEdges.has(edge.id)),
      assembly: { ...before.assembly,
        tubes: Object.fromEntries(Object.entries(before.assembly.tubes).filter(([id]) => !selectedEdges.has(id))),
        wires: Object.fromEntries(Object.entries(before.assembly.wires).filter(([id]) => !selectedEdges.has(id))),
      },
    }))
    setSelection(null)
    setWorkPoint(null)
    setFirstPort(null)
  }

  function cancelSelection() {
    changeMode('select')
    select(null)
    if (layout === '2d') setSchematicCancelCount(count => count + 1)
    const cleared = clearSchematicSelection(projectRef.current)
    if (cleared !== projectRef.current) updateProject(cleared)
  }

  function locateComponent(id) {
    if (!nodes.some(node => node.id === id)) return
    if (layout === '2d') {
      const base = clearSchematicSelection(projectRef.current)
      updateProject({ ...base, nodes: base.nodes.map(node => node.id === id ? { ...node, selected: true } : node) })
    }
    select({ kind: 'component', id })
  }

  function resetProject(next, runs = []) {
    loadIndex.current += 1
    projectScope.current += 1
    if (dynamicRunId.current) stopDynamic()
    past.current = []
    future.current = []
    updateProject(next)
    setResult(null)
    setDynamicRun(null)
    setCalibrationOpen(false)
    setAutoAssemblyProject(null)
    setModelOpen(false)
    calibrationBasis.current = null
    runsRef.current = runs
    setSimulationRuns(runs)
    setSelectedRunId(runs[0]?.id || '')
    setSimulationMode(runs[0]?.kind || 'steady')
    setSelection(null)
    setFirstPort(null)
    setWorkPoint(null)
    setTab('params')
    setMode('select')
    setSchemeName('')
    setActiveName('')
    setSaveNote('')
    setError('')
    savedRef.current = null
    cameraViewRef.current = null
    setView({ preset: 'iso' })
  }

  function projectSimulationRuns(source, next) {
    if (Array.isArray(source.simulation_runs) || !source.result?.ok) return restoreSimulationRuns(source)
    const schematic = graphJson(next)
    const restoredScene = buildAssembly(next.nodes, next.edges, next.assembly)
    return restoreSimulationRuns(source, { schematic, assembly: simulationGraph(schematic, restoredScene.routes) })
  }

  async function newProject(next) {
    const ticket = ++loadIndex.current
    try {
      await flushNamedScheme()
      if (ticket === loadIndex.current) resetProject(next)
    } catch (reason) {
      if (ticket === loadIndex.current) setError(`当前方案保存失败：${reason.message}`)
    }
  }

  async function doSave() {
    const entered = schemeName.trim()
    if (/[\x00-\x1F\\/:*?"<>|]/.test(entered)) {
      setError('方案名称含有文件系统不支持的字符')
      return
    }
    const name = entered || `方案-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`
    if (name !== activeName && schemes.some(scheme => scheme.name.toLowerCase() === name.toLowerCase())
      && !globalThis.confirm(`覆盖已保存的方案「${name}」？`)) return
    const ticket = loadIndex.current
    try {
      const current = schemeDocument(projectRef.current, runsRef.current)
      const saved = await enqueueSave(name, current)
      if (ticket !== loadIndex.current) return
      savedRef.current = JSON.stringify(current)
      setSchemeName(saved.name)
      setActiveName(saved.name)
      setSaveNote('已保存')
      setError('')
      refreshSchemes()
    } catch (reason) { if (ticket === loadIndex.current) setError(`保存失败：${reason.message}`) }
  }

  async function doLoad(name) {
    const ticket = ++loadIndex.current
    try {
      await flushNamedScheme()
      const data = await loadScheme(name)
      if (ticket !== loadIndex.current) return
      const next = fromGraph(data.graph, lib)
      if (data.calibration) next.calibration = restoreCalibration(data.calibration)
      const runs = projectSimulationRuns(data, next)
      resetProject(next, runs)
      setSchemeName(name)
      setActiveName(name)
      setSaveNote('已打开')
      savedRef.current = JSON.stringify(schemeDocument(next, runs))
    } catch (reason) { if (ticket === loadIndex.current) setError(`读取失败：${reason.message}`) }
  }

  async function importDesign(file) {
    if (!file) return
    const ticket = ++loadIndex.current
    try {
      const source = parseDesignFile(await file.text())
      const { graph: imported, title } = source
      const next = fromGraph(imported, lib)
      if (source.calibration) next.calibration = restoreCalibration(source.calibration)
      if (next.nodes.length !== imported.nodes.length || next.edges.length !== imported.edges.length) {
        throw new Error('方案含有当前元件库不支持的元件或连接')
      }
      await flushNamedScheme()
      if (ticket !== loadIndex.current) return
      resetProject(next, projectSimulationRuns(source, next))
      setSchemeName(title)
      setSaveNote('已导入')
    } catch (reason) {
      if (ticket === loadIndex.current) setError(`导入方案失败：${reason.message}`)
    }
  }

  async function doDelete() {
    if (!activeName || !globalThis.confirm(`删除已保存的方案「${activeName}」？`)) return
    const ticket = ++loadIndex.current
    try {
      await saves.current.catch(() => {})
      await deleteScheme(activeName)
      if (ticket !== loadIndex.current) return
      setSchemeName('')
      setActiveName('')
      setSaveNote('')
      refreshSchemes()
    } catch (reason) { if (ticket === loadIndex.current) setError(`删除失败：${reason.message}`) }
  }

  function validSimulationRoutes() {
    const invalidRoutes = layout === '3d' ? Object.values(scene.routes).filter(route => !route.valid) : []
    if (invalidRoutes.length) {
      setError(invalidRoutes.some(route => route.locked)
        ? '请先复核有冲突的锁定管路，再按装配管长仿真。'
        : '请先处理草稿水管，再使用装配路径长度仿真。原理图可单独运行逻辑水路。')
      setTab('checks')
      return false
    }
    return true
  }

  async function runSim(scenarioNodes) {
    if (!validSimulationRoutes()) return
    const scope = projectScope.current
    const current = projectRef.current
    const runLayout = layout
    const input = Array.isArray(scenarioNodes)
      ? { ...analysisGraph, nodes: analysisGraph.nodes.map(node => ({ ...node,
        params: scenarioNodes.find(item => item.id === node.id)?.data.params || node.params })) }
      : analysisGraph
    setBusy(true)
    setError('')
    try {
      const data = await simulate(input)
      if (scope !== projectScope.current) return
      if (current === projectRef.current && activeLayout.current === runLayout) setResult(data)
      const run = data.ok && recordSimulation({ kind: 'steady', mode: runLayout === '3d' ? 'assembly' : 'schematic',
        graph: input, result: data })
      setSelectedRunId(run?.id || '')
      setSimulationMode('steady')
      setTab('results')
    } catch (reason) {
      if (scope === projectScope.current) setError(`仿真失败：${reason.message}`)
    }
    finally { setBusy(false) }
  }

  async function runDynamic(config) {
    if (dynamicRunId.current || busy || !validSimulationRoutes()) return null
    const scope = projectScope.current
    const runId = crypto.randomUUID()
    const input = analysisGraph
    const mode = layout === '3d' ? 'assembly' : 'schematic'
    dynamicRunId.current = runId
    setDynamicBusy(true)
    setError('')
    try {
      const data = await simulateDynamic({ ...config, graph: input, mode, run_id: runId, capture_edge_flows: true })
      if (scope !== projectScope.current) return null
      setDynamicRun({ data, input, mode })
      const run = data.samples?.length && recordSimulation({ id: runId, kind: 'dynamic', mode: mode,
        graph: input, result: data, config })
      setSelectedRunId(run?.id || '')
      return data
    } catch (reason) {
      if (scope === projectScope.current) setError(`动态仿真失败：${reason.message}`)
      return null
    } finally {
      dynamicRunId.current = null
      setDynamicBusy(false)
    }
  }

  async function stopDynamic() {
    const runId = dynamicRunId.current
    const scope = projectScope.current
    if (!runId) return
    try {
      const reply = await cancelDynamic(runId)
      if (!reply.cancelled && dynamicRunId.current === runId) {
        await new Promise(resolve => setTimeout(resolve, 150))
        if (dynamicRunId.current === runId) await cancelDynamic(runId)
      }
    } catch (reason) {
      if (dynamicRunId.current === runId && scope === projectScope.current) setError(`取消动态仿真失败：${reason.message}`)
    }
  }

  async function doExport(options) {
    setExportBusy(true)
    setExportError('')
    try {
      // Give the dialog a paint before generating the offline canvas images.
      await new Promise(resolve => setTimeout(resolve, 0))
      const { title, files, sections, views, schematicViews, author, revision, notes, runIds } = options
      const simulation_runs = simulationRuns.filter(run => runIds.includes(run.id))
      const assembly_views = needsViews(files, sections)
        ? await captureAssemblyViews({ scene, cabinet: assembly.cabinet, views,
          currentCamera: cameraViewRef.current, showFlow, showWires: lineVisibility['3d'].electrical })
        : []
      const schematic_views = schematicViews.length
        ? await captureSchematicViews({ nodes, edges, views: schematicViews, wireColors: scene.wireColors }) : []
      const { cut, report: assembly_cut, csv: cut_csv } = cutExport(nodes, scene)
      const materials = partsList(nodes, lib, cut.groups)
      const report_meta = { author: author.trim(), revision: revision.trim(), notes: notes.trim() }
      const project_data = files.includes('project') ? { format: 'ro-designer', version: 1, title, graph,
        ...(simulation_runs.length ? { simulation_runs } : {}),
        ...(project.calibration ? { calibration: project.calibration } : {}) } : undefined
      const logical_graph = { nodes: graph.nodes, edges: graph.edges }
      const assembly_details = exportAssemblyDetails(logical_graph, scene, assembly.cabinet)
      await downloadDesignFiles({ title, files, sections, report_meta, project_data,
        graph: { nodes: analysisGraph.nodes, edges: analysisGraph.edges }, logical_graph, assembly_views, schematic_views,
        wire_circuits: files.includes('pdf') ? Object.fromEntries(scene.wireColors) : undefined,
        assembly_details, assembly_cut, material_rows: materials, simulation_runs, lib_version: lib.version,
        cut_csv: files.includes('cuts') ? cut_csv : undefined,
        bom_csv: files.includes('bom') ? materialCsv(materials) : undefined,
      })
      setExportOpen(false)
    } catch (reason) { setExportError(`导出失败：${reason.message}`) }
    finally { setExportBusy(false) }
  }

  async function compareCalibration(request) {
    if (!validSimulationRoutes()) throw new Error('请先复核三维管路，或切换原理图再运行。')
    const basis = projectRef.current
    const mode = layout === '3d' ? 'assembly' : 'schematic'
    calibrationBasis.current = null
    const report = await evaluateCalibration({ ...request, mode, graph: analysisGraph })
    if (basis !== projectRef.current) throw new Error('方案或实测数据已更新，请重新计算。')
    calibrationBasis.current = { basis, report, mode }
    return report
  }

  function confirmCalibration(report) {
    const state = calibrationBasis.current
    if (state?.report !== report || state.basis !== projectRef.current) throw new Error('当前拟合结果已过期，请重新计算。')
    const next = applyCalibration(state.basis, report, crypto.randomUUID(), new Date().toISOString(), state.mode)
    commit(() => next)
    calibrationBasis.current = null
  }

  function openModelLibrary() {
    setModelTargetId(selectedNode?.id || '')
    setModelOpen(true)
    loadModelLibrary()
  }

  async function loadModelLibrary() {
    setModelLoadError('')
    setModelCatalog(null)
    try { setModelCatalog(await getComponentModels()) }
    catch (reason) { setModelLoadError(reason.message) }
  }

  function applyModel(profile) {
    const target = projectRef.current.nodes.find(node => node.id === modelTargetId)
    if (!target || target.data.compId !== profile.component_type) throw new Error('请选择同类元件作为应用目标。')
    const params = { ...target.data.params }
    const previousKeys = params.model_ref?.parameter_keys
    if (Array.isArray(previousKeys)) for (const key of previousKeys) delete params[key]
    const { id, manufacturer, model, source, version, source_kind, ranges, units, notes, builtin } = profile
    const model_ref = { id, manufacturer, model, source, version, source_kind, ranges, units, notes, builtin,
      parameter_keys: Object.keys(profile.params) }
    const next = { ...params, ...structuredClone(profile.params), model_ref }
    commit(before => ({ ...before, nodes: before.nodes.map(node => node.id === target.id
      ? { ...node, data: { ...node.data, params: next } } : node) }))
  }

  function applyAutomaticAssembly(proposed) {
    const current = projectRef.current
    if (current !== autoAssemblyProject) throw new Error('方案已变更，请关闭并重新发起自动排布。')
    const fixed = lockedAssemblyComponentIds(current.edges, current.assembly)
    const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
    if ([...fixed].some(id => !same(current.assembly.placements[id], proposed.placements[id]))
        || Object.entries(current.assembly.tubes).some(([id, settings]) => settings?.lock
          && !same(settings, proposed.tubes[id]))) {
      throw new Error('排布涉及已锁定水管或其端点，建议保留当前装配后重试。')
    }
    if (fixed.size) {
      const candidate = buildAssembly(current.nodes, current.edges, proposed)
      if (Object.values(scene.routes).some(route => route.locked && route.valid && !candidate.routes[route.edge.id]?.valid)) {
        throw new Error('此排布占用了已锁定管路的安装空间，请调整固定元件后重新排布。')
      }
    }
    commit(before => ({ ...before, assembly: proposed }))
    setAutoAssemblyProject(null)
    activeLayout.current = '3d'
    setLayout('3d')
    cancelSelection()
    setTab('checks')
    setView({ preset: 'iso' })
  }

  useEffect(() => {
    function onKey(event) {
      const action = shortcutFor(event, { layout, dialogOpen: exportOpen || calibrationOpen || modelOpen ||
        Boolean(autoAssemblyProject || schematicArrangeProject), ready: Boolean(lib) })
      if (!action) return
      event.preventDefault()
      switch (action) {
        case 'save':
          if (isEditorField(document.activeElement)) document.activeElement.blur()
          doSave()
          break
        case 'undo': restore(past, future); break
        case 'redo': restore(future, past); break
        case 'duplicate':
          if (layout !== '2d' || selectedNode?.selected) duplicateSelected()
          break
        case 'cancel': cancelSelection(); break
        case 'delete': deleteSelected(); break
        case 'move': case 'rotate': case 'connect': changeMode(action); break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!lib) return <main className="loading">{error || '正在加载元件库…'}</main>

  const tubeCount = Object.keys(scene.routes).length
  const capacityWarning = scene.diagnostics.find(issue => issue.kind === 'terminal-capacity')
  const status = scene.diagnostics.length ? `${scene.diagnostics.length} 项需检查` : '几何检查通过'
  const tabs = layout === '3d' ? [['params', '属性'], ['checks', '检查'], ['bom', '材料'], ['results', '仿真']]
    : [['params', '参数'], ['results', '仿真'], ['bom', '材料']]
  const dynamicOpen = tab === 'results' && simulationMode === 'dynamic'
  const dynamicMode = layout === '3d' ? 'assembly' : 'schematic'
  const selectedSteady = selectedRun?.kind === 'steady' ? selectedRun : null
  const selectedDynamic = selectedRun?.kind === 'dynamic' ? selectedRun : null
  const resultBasis = selectedRun || (dynamicOpen && dynamicRun && { graph: dynamicRun.input, mode: dynamicRun.mode })
  const staleRun = resultBasis && (resultBasis.mode !== dynamicMode || !sameSimulationGraph(resultBasis.graph, analysisGraph))

  return <main className="app cad-app">
    <header className="topbar cad-topbar">
      <div className="cad-brand"><span aria-hidden="true">RO</span><h1>净水器设计器 <small>v{__APP_VERSION__}</small></h1></div>
      <div className="cad-project-actions">
        <button type="button" onClick={() => newProject(empty)}>新建</button>
        <select aria-label="打开方案" value="" onChange={event => {
          if (event.target.value === 'sample') newProject(makeSample(lib))
          else if (event.target.value === 'import') importInput.current?.click()
          else if (event.target.value.startsWith('saved:')) doLoad(event.target.value.slice(6))
        }}>
          <option value="">打开方案</option>
          <option value="sample">厨下 RO 参考方案</option>
          <option value="import">导入方案 JSON…</option>
          {schemes.map(scheme => <option key={scheme.name} value={`saved:${scheme.name}`}>{scheme.name}</option>)}
        </select>
        <input type="file" hidden ref={importInput} accept=".json,application/json" onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          importDesign(file)
        }} />
        <input className="scheme-input" aria-label="方案名称" placeholder="方案名称"
          value={schemeName} onChange={event => { setSchemeName(event.target.value); setSaveNote('') }} />
        <button type="button" className="cad-primary" onClick={doSave} title="保存方案 (Ctrl+S)"
          aria-keyshortcuts="Control+S Meta+S">保存</button>
        <span className="save-status" role="status">{saveNote}</span>
      </div>
      <div className="cad-project-actions cad-file-tools">
        <button type="button" onClick={openModelLibrary}>元件型号库</button>
        <button type="button" onClick={() => setCalibrationOpen(true)}>实测校准</button>
        <button type="button" disabled={busy} onClick={() => { setExportError(''); setExportOpen(true) }}>导出资料</button>
        <button type="button" className="danger" onClick={doDelete} disabled={!activeName}>删除方案</button>
      </div>
    </header>
    {error && <div className="err-banner" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="关闭提示">×</button></div>}
    <div className="main">
      <Palette lib={lib} onAdd={type => addComponent(type)} />
      <section className="canvas-col" aria-label="设计工作台">
        <div className="cad-toolbar">
          <div className="cad-tools" aria-label="工作台">
            {[['3d', '三维装配'], ['2d', '原理图']].map(([kind, label]) => <button key={kind} type="button"
              className={layout === kind ? 'active' : ''} onClick={() => {
                activeLayout.current = kind
                setLayout(kind); setTab('params'); cancelSelection(); setResult(null)
              }}>{label}</button>)}
          </div>
          <div className="cad-tools" aria-label="编辑历史">
            <button type="button" title="撤销 (Ctrl+Z)" aria-label="撤销" aria-keyshortcuts="Control+Z Meta+Z"
              disabled={!past.current.length} onClick={() => restore(past, future)}>↶</button>
            <button type="button" title="重做 (Ctrl+Y 或 Ctrl+Shift+Z)" aria-label="重做"
              aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Y Meta+Shift+Z"
              disabled={!future.current.length} onClick={() => restore(future, past)}>↷</button>
          </div>
          <div className="cad-tools">
            <button type="button" disabled={!nodes.length || busy || dynamicBusy}
              onClick={() => setAutoAssemblyProject(projectRef.current)}>自动三维排布</button>
          </div>
          {layout === '2d' && <>
            <div className="cad-tools">
              <button type="button" disabled={!nodes.length} onClick={() => setSchematicArrangeProject(projectRef.current)}
                title="预览按水路主干和分支整理的原理图">整理原理图</button>
              {nodes.length > 5 && <button type="button" className={schematicMap ? 'active' : ''}
                aria-pressed={schematicMap} onClick={() => setSchematicMap(show => !show)}>缩略图</button>}
            </div>
          </>}
          {layout === '3d' && <>
            <div className="cad-tools" aria-label="装配工具">
              {controls.map(([name, label, key]) => <button key={name} type="button" className={mode === name ? 'active' : ''}
                title={`${label} (${key})`} aria-keyshortcuts={key}
                onClick={() => changeMode(name)}>{label}</button>)}
            </div>
            <label className="cad-option"><input type="checkbox" checked={snap} onChange={event => setSnap(event.target.checked)} />吸附 5 mm</label>
            <label className="cad-option"><input type="checkbox" checked={showFlow} disabled={!showWater}
              onChange={event => setShowFlow(event.target.checked)} />流向</label>
          </>}
          <div className="cad-line-layers" role="group" aria-label="线路显示">
            <label className="cad-option schematic-key" title="显示水路图层">
              <input type="checkbox" checked={showWater} onChange={event => setLineLayer('water', event.target.checked)} />
              <i aria-hidden="true" />水路
            </label>
            <label className="cad-option schematic-key electrical" title="显示电路图层">
              <input type="checkbox" checked={showWires} onChange={event => setLineLayer('electrical', event.target.checked)} />
              <i aria-hidden="true" />电路
            </label>
            {showWires && <WireCircuitLegend circuits={scene.wireColors} />}
          </div>
        </div>
        {layout === '2d' ? <>
          <ScenarioBar nodes={nodes} setNodes={setNodes} onRun={runSim} busy={busy || dynamicBusy} />
          <WaterPlayback run={playback} scope={projectScope.current}
            hasWaterEdges={edges.some(edge => !edge.data?.elec)}>{flow =>
              <div className="canvas-wrap"><ReactFlowProvider><Canvas
                nodes={nodes} edges={edges} setNodes={setNodes} setEdges={setEdges} onDrop={(type, pos) => addComponent(type, null, pos)}
                onConnect={connect} onSelect={id => select(id ? { kind: 'component', id } : null)} terminalCounts={terminalCounts}
                cancelCount={schematicCancelCount} arrangeCount={schematicArrangeCount} showMap={schematicMap}
                showWater={showWater} showElectrical={showWires} wireColors={scene.wireColors}
                result={result} showResult {...flow} />
              </ReactFlowProvider></div>
            }</WaterPlayback>
        </> : <AssemblyViewport
          scene={scene} cabinet={assembly.cabinet} selection={selection} mode={mode} firstPort={firstPort}
          cameraViewRef={cameraViewRef}
          snap={snap} showWater={showWater} showWires={showWires} showFlow={showFlow && showWater}
          workPoint={workPoint} view={view} onView={preset => setView({ preset })}
          onSelect={select} onPort={onPort} onAdd={(type, point) => addComponent(type, point)}
          onTransform={(id, position, rotation) => changePlacement(id, { position: position.map(decimal), rotation: rotation.map(decimal) })}
          onWaypointMove={(index, position) => {
            const settings = assembly[routeGroup][selectedRoute?.edge.id]
            if (settings?.waypoints && !settings.lock) changeSettings(routeGroup, selectedRoute.edge.id, { ...settings,
              waypoints: settings.waypoints.map((point, i) => i === index ? position.map(decimal) : point),
            })
          }} />}
        <footer className="cad-status">
          <span>{layout === '2d' ? '左键框选 · 中键或空格+左键拖动平移' : mode === 'connect'
            ? firstPort ? `已选 ${scene.byId[firstPort.componentId]?.label} · ${firstPort.label}，请选择另一端口` : '依次点两个同类接口，连接水管或电线'
            : '左键拖动旋转 · 中键或 Shift+左键拖动平移 · 滚轮缩放'}</span>
          {layout === '3d' && <button type="button" className={scene.diagnostics.length ? 'warn' : ''} onClick={() => setTab('checks')}>
            {nodes.length} 个元件 · {tubeCount} 根水管{showWires && scene.wires.length > 0 ? ` · ${scene.wires.length} 根电线` : ''} · {status}
          </button>}
          {layout === '2d' && capacityWarning && <button type="button" className="warn" title={capacityWarning.message}
            onClick={() => select({ kind: 'component', id: capacityWarning.id })}>{capacityWarning.message}</button>}
        </footer>
      </section>
      <aside className={`rightbar cad-rightbar${dynamicOpen ? ' cad-dynamic-sidebar' : ''}`}>
        <div className="rtabs">{tabs.map(([name, label]) => <button key={name} type="button"
          className={tab === name ? 'active' : ''} onClick={() => setTab(name)}>{label}</button>)}</div>
        {tab === 'params' && (layout === '3d' ? <AssemblyPanel item={selectedItem} route={selectedRoute} wire={Boolean(selectedWire)}
          snapshot={scene} cabinet={assembly.cabinet}
          obstructions={assembly.obstructions}
          onObstruction={obstructions => commit(before => ({ ...before, assembly: { ...before.assembly, obstructions } }))}
          onCabinet={(name, value) => commit(before => ({ ...before, assembly: { ...before.assembly, cabinet: { ...before.assembly.cabinet, [name]: value } } }))}
          onPlacement={values => changePlacement(selectedNode.id, values)} onParam={updateParam} controlContext={controlContext}
          onMove={() => changeMode('move')} onRotate={() => changeMode('rotate')}
          onDuplicate={duplicateSelected} onDelete={deleteSelected}
          settings={assembly[routeGroup][selectedRoute?.edge.id]}
          onRoute={settings => changeSettings(routeGroup, selectedRoute.edge.id, settings)}
          onChecks={() => setTab('checks')} workPoint={workPoint} onWorkPoint={setWorkPoint} />
          : <Inspector compDef={selectedNode?.data.compDef} params={selectedNode?.data.params}
            onChange={updateParam} onDelete={deleteSelected} onDuplicate={duplicateSelected} controlContext={controlContext} />)}
        {tab === 'checks' && <AssemblyChecks scene={scene}
          onLocate={id => select({ kind: scene.byId[id] ? 'component' : scene.routes[id] ? 'tube' : 'wire', id })} />}
        {tab === 'bom' && <Bom nodes={nodes} lib={lib} routes={layout === '3d' ? scene.routes : null}
          onLocate={id => select({ kind: 'tube', id })} />}
        <div className="cad-simulation" hidden={tab !== 'results'}>
          <div className="cad-tools simulation-modes" aria-label="仿真模式">
            {[['steady', '稳态'], ['dynamic', '动态']].map(([value, label]) => <button key={value} type="button"
              className={simulationMode === value ? 'active' : ''} aria-pressed={simulationMode === value}
              onClick={() => switchSimulationMode(value)}>{label}</button>)}
          </div>
          <SimulationHistory runs={simulationRuns} selected={selectedRun} onSelect={selectSimulationRun} onRename={renameSimulationRun} />
          {staleRun && <p className="sim-context" role="status">此结果使用运行时的方案快照，与当前方案或分析模式不同。</p>}
          {simulationMode === 'steady' && tab === 'results' && <>
            {layout === '3d' && <ScenarioBar nodes={nodes} setNodes={setNodes} onRun={runSim} busy={busy || dynamicBusy} assembly />}
            <Results result={selectedSteady?.result ?? result} graph={selectedSteady?.graph ?? analysisGraph} lib={lib}
              assembly={selectedSteady ? selectedSteady.mode === 'assembly' : layout === '3d'} />
          </>}
          <div hidden={simulationMode !== 'dynamic'}>
            <DynamicSimulation graph={analysisGraph} lib={lib} mode={dynamicMode} busy={dynamicBusy}
              onRun={runDynamic} onCancel={stopDynamic} result={selectedDynamic?.result ?? dynamicRun?.data}
              resultGraph={selectedDynamic?.graph ?? dynamicRun?.input} resultConfig={selectedDynamic?.config}
              comparisonRuns={simulationRuns} currentRunId={selectedDynamic?.id} onLocate={locateComponent} />
          </div>
        </div>
      </aside>
    </div>
    {calibrationOpen && <WorkbenchDialog title="实测校准中心" onClose={() => setCalibrationOpen(false)}>
      <CalibrationCenter data={project.calibration || EMPTY_CALIBRATION} graph={graph} lib={lib}
        activeValid={calibrationMatches(nodes, project.calibration?.active)}
        onChange={calibration => commit(before => ({ ...before, calibration }), false, false)}
        onEvaluate={compareCalibration} onApply={confirmCalibration}
        onUndo={() => commit(undoCalibration)} />
    </WorkbenchDialog>}
    {autoAssemblyProject && <AutoAssemblyDialog project={autoAssemblyProject} scene={scene}
      onApply={applyAutomaticAssembly} onClose={() => setAutoAssemblyProject(null)} />}
    {schematicArrangeProject && <SchematicArrangeDialog project={schematicArrangeProject}
      onApply={applySchematicArrangement} onClose={() => setSchematicArrangeProject(null)} />}
    {modelOpen && <WorkbenchDialog title="元件型号库" onClose={() => setModelOpen(false)}>
      {modelLoadError ? <p role="alert">{modelLoadError} <button onClick={loadModelLibrary}>重新加载</button></p>
        : !modelCatalog ? <p role="status">正在读取本机型号库…</p> : <>
          <label className="workbench-target">应用到方案元件<select aria-label="应用到方案元件" value={modelTargetId}
            onChange={event => setModelTargetId(event.target.value)}>
            <option value="">浏览型号</option>
            {nodes.map(node => <option key={node.id} value={node.id}>
              {scene.byId[node.id]?.label || node.data.compDef.name} · {node.id}
            </option>)}
          </select></label>
          <ComponentModelLibrary catalog={modelCatalog} lib={lib}
            selectedComponent={modelTarget && { id: modelTarget.id, compId: modelTarget.data.compId, params: modelTarget.data.params }}
            onApply={applyModel} onSave={async models => setModelCatalog(await saveComponentModels(models))}
            onDelete={async id => setModelCatalog(await deleteComponentModel(id))} />
        </>}
    </WorkbenchDialog>}
    {exportOpen && <ExportDialog title={schemeName.trim() || '净水器设计方案'} simulationRuns={simulationRuns}
      unavailableSchematicViews={SCHEMATIC_VIEWS.filter(([id]) => !schematicViewNodes(nodes, id).length).map(([id]) => id)}
      preferredRunId={selectedRunId}
      onClose={() => setExportOpen(false)} onExport={doExport} busy={exportBusy} error={exportError} />}
  </main>
}
