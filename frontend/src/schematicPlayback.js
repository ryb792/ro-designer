import { edgeId } from './assembly.js'
import { sameSimulationGraph } from './simulationHistory.js'

const ZERO_FLOW = 1e-8
const graphEdgeId = edge => edgeId(edge.from_node, edge.from_port, edge.to_node, edge.to_port)

export function assemblyEdgePaths(graph) {
  const piping = new Set((graph?.nodes || []).filter(node => node.params?.assembly_route === true).map(node => node.id))
  const intoPipe = new Map()
  const outOfPipe = new Map()
  for (const edge of graph?.edges || []) {
    if (piping.has(edge.to_node) && edge.to_port === 'in') intoPipe.set(edge.to_node, edge)
    if (piping.has(edge.from_node) && edge.from_port === 'out') outOfPipe.set(edge.from_node, edge)
  }
  const mapped = new Map()
  for (const [id, inlet] of intoPipe) {
    const outlet = outOfPipe.get(id)
    if (!outlet) continue
    mapped.set(edgeId(inlet.from_node, inlet.from_port, outlet.to_node, outlet.to_port), {
      pipe: id, inlet: graphEdgeId(inlet), outlet: graphEdgeId(outlet),
    })
  }
  return mapped
}

export function playableSimulationRun(runs, preferredId, graph, expanded) {
  const supportsFlow = run => run.kind === 'dynamic'
    ? run.result.samples.some(row => row.edge_flows_lmin || run.mode === 'assembly' && row.component_flows_lmin)
    : Boolean(run.result.edge_flows_lmin || run.mode === 'assembly' && run.result.elements?.length)
  const matching = run => sameSimulationGraph(run.graph, run.mode === 'assembly' ? expanded : graph) && supportsFlow(run)
  return runs.find(run => run.id === preferredId && matching(run)) || runs.find(matching)
}

export function sampleForPlayback(samples, seconds) {
  let lower = 0, upper = samples.length
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2)
    if (samples[middle].time_s <= seconds) lower = middle + 1
    else upper = middle
  }
  return samples[Math.max(0, lower - 1)]
}

export function schematicEdgeFlows(edges, run, sample, routes = assemblyEdgePaths(run?.graph)) {
  const data = run.kind === 'dynamic' ? sample : run.result
  if (!data) return new Map()
  const edgeFlows = data.edge_flows_lmin || {}
  const oldPipes = new Map((run.kind === 'steady' ? data.elements || [] : [])
    .filter(row => row.path === 'pipe').map(row => [row.id, row.q_lmin]))
  return new Map(edges.flatMap(edge => {
    if (edge.data?.elec) return []
    const route = routes.get(edge.id)
    const flow = route ? edgeFlows[route.inlet] ?? edgeFlows[route.outlet]
      ?? data.component_flows_lmin?.[`${route.pipe}:pipe`] ?? oldPipes.get(route.pipe) : edgeFlows[edge.id]
    return Number.isFinite(flow) ? [[edge.id, flow]] : []
  }))
}

export function playbackMarks(flows) {
  const scale = Math.max(0, ...[...flows.values()].map(Math.abs))
  return new Map([...flows].filter(([, flow]) => Math.abs(flow) > ZERO_FLOW).map(([id, flow]) => [id, {
    direction: Math.sign(flow), speed: Math.abs(flow) / scale,
  }]))
}
