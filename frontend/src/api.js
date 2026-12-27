// API 封装：全部走同源 /api
async function jfetch(url, opts = {}) {
  const res = await fetch(url, opts)
  const ct = res.headers.get('content-type') || ''
  const data = ct.includes('application/json') ? await res.json() : { raw: await res.text() }
  if (!res.ok) {
    throw new Error(data.detail || data.error || `HTTP ${res.status}`)
  }
  return data
}

export const getComponents = () => jfetch('/api/components')
export const getComponentModels = () => jfetch('/api/component-models')
export const saveComponentModels = models => jfetch('/api/component-models', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models }),
})
export const deleteComponentModel = id => jfetch(`/api/component-models/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const evaluateCalibration = (request) => jfetch('/api/calibration', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
})
export const simulate = (graph) =>
  jfetch('/api/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(graph),
  })

export const simulateDynamic = (request) => jfetch('/api/simulate/dynamic', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(request),
})

export const cancelDynamic = (runId) => jfetch(`/api/simulate/dynamic/${encodeURIComponent(runId)}`, {
  method: 'DELETE',
})

export const listSchemes = () => jfetch('/api/schemes')
export const saveScheme = (name, payload) =>
  jfetch(`/api/schemes/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
export const loadScheme = (name) => jfetch(`/api/schemes/${encodeURIComponent(name)}`)
export const deleteScheme = (name) =>
  jfetch(`/api/schemes/${encodeURIComponent(name)}`, { method: 'DELETE' })

export async function downloadDesignFiles(payload) {
  const res = await fetch('/api/design-export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = (await res.json()).detail || msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  const disposition = res.headers.get('content-disposition') || ''
  const filename = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  const blob = await res.blob()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename ? decodeURIComponent(filename) : '净水器设计资料'
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
