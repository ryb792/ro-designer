// These markers describe the intended water path, independent of whether the
// part is currently flowing. A tank uses the same connection in both directions.
export function getComponentFlow(definition) {
  if (definition?.model === 'tank' || definition?.id === 'tank') return []
  const waterPorts = (definition?.ports || []).filter(port => !port.elec)
  const inlets = waterPorts.filter(port => port.dir === 'in')
  const outlets = waterPorts.filter(port => port.dir === 'out')

  if (inlets.length && outlets.length) {
    return inlets.flatMap(inlet => outlets.map(outlet => ({
      from: inlet.id,
      to: outlet.id,
      label: `${inlet.label || '进水'} → ${outlet.label || '出水'}`,
    })))
  }
  if (inlets.length && inlets.length === waterPorts.length) {
    return inlets.map(inlet => ({ from: inlet.id, to: null, label: inlet.label || '进水' }))
  }
  if (outlets.length && outlets.length === waterPorts.length) {
    return outlets.map(outlet => ({ from: null, to: outlet.id, label: outlet.label || '出水' }))
  }
  return []
}
