import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MOUSE, PerspectiveCamera,
  Raycaster, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, Plane,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { clearGroup, createAssemblyWorld, disposeObject, populateAssemblyFurniture,
  populateAssemblyModels, populateAssemblyRoutes, VIEW_DIRECTIONS } from './assemblyScene.js'
import { assemblyPointerMode, frameBox } from './view3d.js'

const radians = Math.PI / 180

export default function AssemblyViewport(props) {
  const { scene, cabinet, selection, mode, firstPort, workPoint, showWater = true, showWires, showFlow, snap, view, onView } = props
  const host = useRef(null)
  const engine = useRef(null)
  const overlays = useRef(new Map())
  const latest = useRef(props)
  latest.current = props
  const [error, setError] = useState('')
  const [serviceTarget, setServiceTarget] = useState(null)
  const selectedItem = selection?.kind === 'component' ? scene.byId[selection.id] : null
  const hasServiceSpace = Boolean(selectedItem?.spec.serviceVolumes?.length)
  const showServiceSpace = hasServiceSpace && serviceTarget?.id === selectedItem.id && serviceTarget.mode === mode

  useLayoutEffect(() => {
    const element = host.current
    let renderer
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' })
    } catch {
      setError('三维视图需要支持 WebGL 2 的显卡和驱动。可切换到原理图继续编辑水路。')
      return undefined
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6))
    renderer.outputColorSpace = SRGBColorSpace
    renderer.domElement.className = 'cad-canvas'
    renderer.domElement.setAttribute('aria-label', '净水器三维装配')
    element.prepend(renderer.domElement)

    const world = createAssemblyWorld()
    const camera = new PerspectiveCamera(39, 1, 0.6, 18000)
    const orbit = new OrbitControls(camera, renderer.domElement)
    orbit.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: null }
    orbit.minDistance = 30
    orbit.maxDistance = 11000
    orbit.zoomToCursor = true
    const gizmo = new TransformControls(camera, renderer.domElement)
    gizmo.setSize(0.77)
    world.add(gizmo.getHelper())
    const furniture = new Group(), components = new Group(), pipeGroup = new Group(), handles = new Group()
    world.add(furniture, components, pipeGroup, handles)
    const ray = new Raycaster()
    ray.params.Line.threshold = 4
    const pointer = new Vector2()
    const projected = new Vector3()
    const groups = new Map()
    let bounds = null, keepFramed = true, fitting = false
    let frame = 0, startedAt = null, handledDrag = false
    let cameraPointer = null

    function redraw() {
      frame = 0
      renderer.render(world, camera)
      if (latest.current.cameraViewRef) {
        latest.current.cameraViewRef.current = {
          direction: camera.position.clone().sub(orbit.target).normalize().toArray(), fov: camera.fov,
        }
      }
      for (const { element: marker, point, owner } of overlays.current.values()) {
        if (owner && groups.has(owner)) {
          const local = new Vector3(...point)
          projected.copy(groups.get(owner).localToWorld(local))
        } else {
          projected.set(...point)
        }
        projected.project(camera)
        marker.style.visibility = projected.z > 1 || projected.z < -1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 ? 'hidden' : 'visible'
        marker.style.left = `${(projected.x + 1) * 50}%`
        marker.style.top = `${(1 - projected.y) * 50}%`
      }
    }

    function requestRender() {
      if (!frame) frame = requestAnimationFrame(redraw)
    }

    function resize() {
      const { clientWidth: width, clientHeight: height } = element
      if (!width || !height) return
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
      if (keepFramed && bounds) fitCurrentView()
      requestRender()
    }

    function fitCurrentView(direction = camera.position.clone().sub(orbit.target)) {
      if (!bounds || bounds.isEmpty()) return
      if (!direction.lengthSq()) direction.set(0.78, 0.55, 1)
      const { target, position, distance } = frameBox(bounds, camera, direction, orbit.minDistance)
      fitting = true
      keepFramed = true
      orbit.maxDistance = Math.max(11000, distance * 4)
      camera.far = orbit.maxDistance + bounds.getSize(new Vector3()).length()
      camera.updateProjectionMatrix()
      orbit.target.copy(target)
      camera.position.copy(position)
      orbit.update()
      fitting = false
      requestRender()
    }

    function setBounds(next) {
      const first = bounds === null
      bounds = new Box3().setFromObject(furniture).union(next)
      if (first) setView('iso')
    }

    function setView(preset) {
      const direction = VIEW_DIRECTIONS[preset]
      fitCurrentView(direction ? new Vector3(...direction) : undefined)
    }

    function orbitChanged() {
      if (!fitting) keepFramed = false
      requestRender()
    }

    function fromPointer(event) {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.set(2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height)
      ray.setFromCamera(pointer, camera)
      return ray
    }
    function preparePointer(event) {
      const input = assemblyPointerMode(event)
      if (input === 'ignore') {
        event.preventDefault()
        event.stopImmediatePropagation()
      } else if (input === 'camera' && cameraPointer === null && !gizmo.dragging) {
        event.preventDefault()
        cameraPointer = event.pointerId
        startedAt = null
        gizmo.enabled = false
      }
    }
    function stopCameraPointer(event) {
      if (cameraPointer !== event.pointerId) return false
      cameraPointer = null
      gizmo.enabled = true
      return true
    }
    function pointerDown(event) {
      if (assemblyPointerMode(event) !== 'primary') return
      startedAt = [event.clientX, event.clientY]
      handledDrag = gizmo.dragging || !!gizmo.axis
    }
    function pointerUp(event) {
      if (stopCameraPointer(event)) return
      if (!startedAt || event.button !== 0) return
      const movement = Math.hypot(event.clientX - startedAt[0], event.clientY - startedAt[1])
      startedAt = null
      if (movement > 5 || handledDrag || gizmo.dragging) return
      const hits = fromPointer(event).intersectObjects([components, pipeGroup], true)
      for (const hit of hits) {
        let object = hit.object
        while (object && !object.userData.selection) object = object.parent
        if (object?.userData.selection) {
          latest.current.onSelect(object.userData.selection)
          return
        }
      }
      latest.current.onSelect(null)
    }
    function cancelPointer(event) {
      stopCameraPointer(event)
      startedAt = null
    }
    function suppressContextMenu(event) { event.preventDefault() }
    function drop(event) {
      const type = event.dataTransfer.getData('application/ro-comp')
      if (!type) return
      event.preventDefault()
      const point = fromPointer(event).ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), new Vector3())
      if (point) latest.current.onAdd(type, point.toArray())
    }
    function dragOver(event) { event.preventDefault() }
    function moveEnd() {
      const object = gizmo.object
      if (!object) return
      if (object.userData.waypoint != null) {
        latest.current.onWaypointMove(object.userData.waypoint, object.position.toArray())
      } else if (object.userData.selection?.kind === 'component') {
        latest.current.onTransform(object.userData.selection.id, object.position.toArray(),
          [object.rotation.x, object.rotation.y, object.rotation.z].map(value => value / radians))
      }
    }
    function dragging(event) { orbit.enabled = !event.value }
    function onContextLost(event) {
      event.preventDefault()
      setError('三维绘图上下文已丢失，请切换工作台后重新打开。')
    }

    renderer.domElement.addEventListener('pointerdown', preparePointer, { capture: true })
    renderer.domElement.addEventListener('pointerdown', pointerDown)
    renderer.domElement.addEventListener('pointerup', pointerUp)
    renderer.domElement.addEventListener('pointercancel', cancelPointer)
    renderer.domElement.addEventListener('lostpointercapture', cancelPointer)
    renderer.domElement.addEventListener('contextmenu', suppressContextMenu)
    renderer.domElement.addEventListener('webglcontextlost', onContextLost)
    element.addEventListener('dragover', dragOver)
    element.addEventListener('drop', drop)
    gizmo.addEventListener('dragging-changed', dragging)
    gizmo.addEventListener('objectChange', requestRender)
    gizmo.addEventListener('change', requestRender)
    gizmo.addEventListener('mouseUp', moveEnd)
    orbit.addEventListener('change', orbitChanged)
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    engine.current = { components, pipeGroup, handles, furniture, groups, gizmo, requestRender, setView, setBounds }
    return () => {
      engine.current = null
      observer.disconnect()
      cancelAnimationFrame(frame)
      orbit.dispose()
      gizmo.dispose()
      disposeObject(world)
      renderer.dispose()
      renderer.domElement.remove()
      element.removeEventListener('dragover', dragOver)
      element.removeEventListener('drop', drop)
    }
  }, [])

  useLayoutEffect(() => {
    const current = engine.current
    if (!current) return
    clearGroup(current.furniture)
    populateAssemblyFurniture(current.furniture, scene, cabinet)
    current.requestRender()
  }, [cabinet, scene])

  useLayoutEffect(() => {
    const current = engine.current
    if (!current) return
    const { components, pipeGroup, gizmo, groups, requestRender } = current
    gizmo.detach()
    clearGroup(components)
    clearGroup(pipeGroup)
    groups.clear()
    const models = populateAssemblyModels(components, scene, { selection, showFlow, showServiceSpace })
    for (const [id, model] of models.groups) groups.set(id, model)
    populateAssemblyRoutes(pipeGroup, scene, { selection, showWater, showWires })
    current.setBounds(models.bounds.expandByObject(pipeGroup))
    requestRender()
  }, [scene, cabinet, selection, showWater, showWires, showFlow, showServiceSpace])

  useLayoutEffect(() => {
    const current = engine.current
    if (!current) return
    const { gizmo, groups, handles, requestRender } = current
    gizmo.detach()
    clearGroup(handles)
    gizmo.setTranslationSnap(snap ? 5 : null)
    gizmo.setRotationSnap(snap ? 15 * radians : null)
    gizmo.showX = true
    gizmo.showY = true
    gizmo.showZ = true
    if (selection?.kind === 'component' && (mode === 'move' || mode === 'rotate')) {
      const object = groups.get(selection.id)
      if (object) {
        gizmo.setMode(mode === 'move' ? 'translate' : 'rotate')
        gizmo.setSpace(mode === 'move' ? 'world' : 'local')
        if (scene.byId[selection.id]?.countertop) {
          gizmo.showX = mode === 'move'
          gizmo.showY = mode === 'rotate'
          gizmo.showZ = mode === 'move'
        }
        gizmo.attach(object)
      }
    } else if ((selection?.kind === 'tube' || selection?.kind === 'wire') && workPoint != null) {
      const route = selection.kind === 'tube' ? showWater && scene.routes[selection.id]
        : showWires && scene.wires.find(wire => wire.edge.id === selection.id)
      const point = route?.locked ? null : route?.waypoints?.[workPoint]
      if (point) {
        const handle = new Mesh(new BoxGeometry(7, 7, 7), new MeshBasicMaterial({ color: '#ef9729' }))
        handle.position.set(...point)
        handle.userData.waypoint = workPoint
        handles.add(handle)
        gizmo.setMode('translate')
        gizmo.setSpace('world')
        gizmo.attach(handle)
      }
    }
    requestRender()
  }, [scene, selection, mode, workPoint, snap, showWater, showWires, showFlow, showServiceSpace])

  useEffect(() => {
    if (view) engine.current?.setView(view.preset)
  }, [view])

  useEffect(() => { engine.current?.requestRender() })

  const portItems = mode === 'connect' ? scene.items : selectedItem ? [selectedItem] : []
  function markerRef(key, point, owner) {
    return element => {
      if (element) overlays.current.set(key, { element, point, owner })
      else overlays.current.delete(key)
    }
  }

  return (
    <div className={`cad-host cad-mode-${mode}`} ref={host}>
      {error && <div className="cad-error" role="alert">{error}</div>}
      {!error && portItems.flatMap(item => Object.values(item.ports)
        .filter(port => port.medium === 'water' ? showWater : showWires)
        .map(port => {
          const key = `${item.id}:${port.id}`
          const active = firstPort?.componentId === item.id && firstPort?.id === port.id
          return <button className={`cad-port ${port.medium} ${active ? 'chosen' : ''}`} key={key}
            ref={markerRef(key, item.spec.ports[port.id].position, item.id)}
            aria-label={`${item.label} ${port.label}`}
            title={`${item.label} · ${port.label}${port.outerDiameter ? ` · Ø${port.outerDiameter} mm` : ''}`}
            onClick={() => props.onPort(port)}>
            <span>{port.label}</span>
          </button>
        }))}
      {!error && !scene.items.length && <div className="cad-empty">从左侧添加或拖入元件</div>}
      <div className="cad-views" aria-label="视图方向">
        <button type="button" onClick={() => engine.current?.setView('fit')} title="显示柜体、元件和管路">适合窗口</button>
        {[['iso', '等轴'], ['top', '俯视'], ['front', '正视'], ['right', '侧视']].map(([id, name]) => (
          <button key={id} className={view?.preset === id || (!view && id === 'iso') ? 'active' : ''}
            onClick={() => onView(id)}>{name}</button>
        ))}
        {hasServiceSpace && (
          <button type="button" className="cad-service-toggle" aria-pressed={showServiceSpace}
            title="显示选中元件的拆装空间（琥珀色虚线）"
            onClick={() => setServiceTarget(showServiceSpace ? null : { id: selectedItem.id, mode })}>
            拆装空间
          </button>
        )}
      </div>
    </div>
  )
}
