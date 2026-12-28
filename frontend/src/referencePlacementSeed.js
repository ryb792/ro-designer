import { defaultGraph } from './defaultGraph.js'
import { samplePlacements } from './sampleAssembly.js'

function waterConnections(nodes, edges) {
  const byId = new Map(nodes.map(node => [node.id, node.data]))
  const connections = new Map(nodes.map(node => [node.id, []]))
  for (const edge of edges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target || edge.data?.elec
        || source.compDef?.ports.find(port => port.id === edge.sourceHandle)?.elec
        || target.compDef?.ports.find(port => port.id === edge.targetHandle)?.elec) continue
    connections.get(edge.source).push([edge.sourceHandle, target.compId, edge.targetHandle, edge.target])
    connections.get(edge.target).push([edge.targetHandle, source.compId, edge.sourceHandle, edge.source])
  }
  return connections
}

function connectedBySignature(nodes, connections) {
  const groups = new Map()
  for (const node of nodes) {
    const neighbors = connections.get(node.id)
    if (!neighbors.length) continue
    const signature = JSON.stringify([node.data.compId, neighbors.map(link => JSON.stringify(link.slice(0, 3))).sort()])
    const peers = groups.get(signature) || []
    peers.push(node.id)
    groups.set(signature, peers)
  }
  return groups
}

export function referencePlacementSeed(nodes, edges) {
  const reference = defaultGraph()
  const actualLinks = waterConnections(nodes, edges)
  const referenceLinks = waterConnections(reference.nodes, reference.edges)
  const actualGroups = connectedBySignature(nodes, actualLinks)
  const templateGroups = connectedBySignature(reference.nodes, referenceLinks)
  if (actualGroups.size !== templateGroups.size) return null
  const matched = new Map()
  for (const [signature, from] of templateGroups) {
    const to = actualGroups.get(signature)
    if (from.length !== 1 || to?.length !== 1) return null
    matched.set(from[0], to[0])
  }
  for (const [from, to] of matched) {
    const expected = referenceLinks.get(from).map(([port, type, otherPort, id]) =>
      JSON.stringify([port, type, otherPort, matched.get(id)])).sort()
    const actual = actualLinks.get(to).map(link => JSON.stringify(link)).sort()
    if (expected.some((link, i) => link !== actual[i])) return null
  }
  for (const disconnected of reference.nodes.filter(node => !referenceLinks.get(node.id).length)) {
    const matches = nodes.filter(node => !actualLinks.get(node.id).length && node.data.compId === disconnected.data.compId)
    if (matches.length === 1) matched.set(disconnected.id, matches[0].id)
  }
  return Object.fromEntries([...matched].map(([id, actualId]) => [actualId, samplePlacements[id]]))
}
