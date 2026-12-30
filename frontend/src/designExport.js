import { buildCutList, cutListCsv, recordsCsv } from './cutList.js'

export const EXPORT_FILES = [
  ['pdf', '设计报告 PDF'], ['project', '原始方案 JSON'], ['cuts', '裁管清单 CSV'],
  ['bom', '材料清单 CSV'], ['views', '三维视图 PNG'], ['simulation', '仿真结果文件'],
]
export const REPORT_SECTIONS = [
  ['overview', '方案总览'], ['assembly', '三维装配'], ['schematic', '画布原理图'],
  ['hydraulic', '分段水路与接口表'], ['electrical', '分组接线与端子表'], ['components', '元件参数与装配尺寸'],
  ['tubes', '裁管清单'], ['checks', '装配与锁定检查'], ['simulation', '仿真结果'],
  ['bom', '材料与预算'],
]
export const SCHEMATIC_VIEWS = [['combined', '水电总图'], ['water', '水路图'], ['electric', '电路图']]
export const REPORT_VIEWS = [
  ['iso', '等轴总览'], ['front', '正视'], ['top', '俯视'], ['right', '右视'], ['current', '当前角度'],
]

export function schematicViewNodes(nodes, view) {
  return nodes.filter(node => !node.hidden && (view === 'combined' ||
    node.data.compDef.ports.some(port => Boolean(port.elec) === (view === 'electric'))))
}

export function needsViews(files, sections) {
  return files.includes('views') || (files.includes('pdf') && sections.includes('assembly'))
}

export function exportAssemblyDetails(graph, scene, cabinet) {
  const componentIds = new Map(graph.nodes.map((node, index) => [node.id, `C${String(index + 1).padStart(2, '0')}`]))
  return {
    cabinet,
    components: scene.items.map(item => ({
      id: item.id, tag: componentIds.get(item.id), label: item.label,
      catalog_name: item.node.data.compDef?.name || item.type,
      model: item.placement.name || '', accuracy: item.spec.accuracy,
      size: item.spec.size, position: item.placement.position, rotation: item.placement.rotation,
      params: Object.fromEntries((item.node.data.compDef?.params || []).map(def => [
        def.key, item.node.data.params[def.key] ?? def.default,
      ])),
      ports: Object.values(item.ports).map(({ id, label, medium, fitting, outerDiameter,
        insertionDepth, straightLength, position, normal }) => ({
        id, label, medium, fitting, outerDiameter, insertionDepth, straightLength, position, normal,
      })),
    })),
    diagnostics: scene.diagnostics.map(({ message }) => ({ message })),
    obstructions: scene.obstructions.map(({ name, position, size }) => ({ name, position, size })),
  }
}

export function materialCsv(parts) {
  return recordsCsv([
    ['材料', '数量', '单位', '参考单价（元）', '参考小计（元）', '规格与备注', '依据'],
    ...parts.map(row => [row.item, row.quantity, row.unit, row.price, row.total, row.note, row.source]),
  ])
}

export function cutExport(nodes, scene) {
  const cut = buildCutList(nodes, scene.routes)
  const report = {
    routes: cut.rows.filter(row => row.valid), draftCount: cut.draftCount,
    lockedConflictCount: cut.lockedConflictCount, diagnosticCount: scene.diagnostics.length,
  }
  return { cut, report, csv: cutListCsv(cut.rows) }
}

export function parseDesignFile(text) {
  const source = JSON.parse(text.replace(/^\uFEFF/, ''))
  const graph = source?.graph || source
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges) || graph.nodes.some(node =>
    !node || typeof node.id !== 'string' || typeof node.component_id !== 'string' ||
      (node.params != null && (typeof node.params !== 'object' || Array.isArray(node.params))),
  ) || graph.edges.some(edge => !edge || typeof edge.from_node !== 'string' || typeof edge.to_node !== 'string' ||
    typeof edge.from_port !== 'string' || typeof edge.to_port !== 'string')) {
    throw new Error('文件缺少可读取的元件或连线数据')
  }
  const title = typeof source?.title === 'string' ? source.title.trim() : ''
  return { graph, title,
    ...(Array.isArray(source?.simulation_runs) ? { simulation_runs: source.simulation_runs } : {}),
    ...(source?.calibration && typeof source.calibration === 'object' ? { calibration: source.calibration } : {}),
    ...(source?.result?.ok === true ? { result: source.result, saved_at: source.saved_at } : {}),
  }
}
