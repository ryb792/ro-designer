import { planAutomaticAssembly } from './autoPlacement.js'
import { referencePlacementSeed } from './referencePlacementSeed.js'

self.onmessage = ({ data }) => {
  const { nodes, edges, assembly, fixedIds, keepManualWaypoints } = data
  try {
    const result = planAutomaticAssembly(nodes, edges, assembly, {
      fixedIds, keepManualWaypoints, seedPlacements: referencePlacementSeed(nodes, edges),
    })
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error.message || '自动排布无法完成。' })
  }
}
