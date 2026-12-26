const TYPES = { steady: '稳态', dynamic: '动态' }

export const simulationKindLabel = kind => TYPES[kind] || '仿真'
export const simulationModeLabel = mode => mode === 'assembly' ? '三维装配' : '原理图'

export function runTimeLabel(value) {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime())
    ? date.toLocaleString('zh-CN', { hour12: false }) : '时间未记录'
}

export function newSimulationRun({ id, kind, mode, graph, result, config, history, createdAt = new Date().toISOString() }) {
  const prefix = simulationKindLabel(kind)
  const used = new Set(history.map(run => run.name))
  let sequence = history.filter(run => run.kind === kind).length + 1
  let name = `${prefix} ${String(sequence).padStart(2, '0')}`
  while (used.has(name)) {
    sequence += 1
    name = `${prefix} ${String(sequence).padStart(2, '0')}`
  }
  return { id, kind, name, mode, created_at: createdAt, graph: structuredClone({ nodes: graph.nodes, edges: graph.edges }),
    result, ...(config ? { config } : {}) }
}

export function restoreSimulationRuns(source, legacyGraph) {
  const runs = source?.simulation_runs
  if (Array.isArray(runs)) {
    const seen = new Set()
    return runs.filter(run => {
      if (typeof run?.id !== 'string' || !run.id || seen.has(run.id) || typeof run.name !== 'string' || !run.name.trim()
        || !['steady', 'dynamic'].includes(run.kind) || !['assembly', 'schematic'].includes(run.mode)
        || !Array.isArray(run.graph?.nodes) || !Array.isArray(run.graph?.edges)
        || !run.result || typeof run.result !== 'object'
        || (run.kind === 'steady' ? run.result.ok !== true
          : !Array.isArray(run.result.samples) || !run.result.samples.length || !Array.isArray(run.result.events))) return false
      seen.add(run.id)
      return true
    })
  }
  if (source?.result?.ok === true && legacyGraph) {
    const mode = source.result.elements?.some(element => element.id?.startsWith('route-pipe-')) ? 'assembly' : 'schematic'
    const graph = legacyGraph[mode] || legacyGraph.schematic
    return [newSimulationRun({ id: 'legacy-steady', kind: 'steady', mode, graph, result: source.result,
      history: [], createdAt: source.saved_at || '' })]
  }
  return []
}

export function sameSimulationGraph(first, second) {
  if (!first || !second) return false
  const key = graph => JSON.stringify({
    nodes: graph.nodes.map(({ id, component_id, params }) => ({ id, component_id, params })), edges: graph.edges,
  })
  return key(first) === key(second)
}

export function simulationFileCount(runs) {
  return runs.reduce((count, run) => count + (run.kind === 'dynamic' ? 2 : 1), 0)
}
