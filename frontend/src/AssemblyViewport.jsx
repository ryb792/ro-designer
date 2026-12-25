import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AmbientLight, AxesHelper, Box3, BoxGeometry, BufferGeometry, Color, Curve, DirectionalLight,
  EdgesGeometry, Group, Line, LineBasicMaterial, LineDashedMaterial, LineSegments,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Raycaster, Scene,
  SRGBColorSpace, TubeGeometry, Vector2, Vector3, WebGLRenderer, Path, Plane, Shape, ShapeGeometry,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { makeComponentModel } from './components3d.js'
import { frameBox } from './view3d.js'
import { makeFlowMarks } from './flowMarks.js'

const CAD_COLOR = '#f4f7fa'
const radians = Math.PI / 180

class RoutedCurve extends Curve {
  constructor(points) {
    super()
    this.points = points.map(point => new Vector3(...point))
    this.arcLengthDivisions = this.points.length - 1
  }
  getPoint(t, target = new Vector3()) {
    const fraction = t * (this.points.length - 1)
    const index = Math.min(Math.floor(fraction), this.points.length - 2)
    return target.copy(this.points[index]).lerp(this.points[index + 1], fraction - index)
  }
  getPointAt(t, target) { return this.getPoint(t, target) }
  getTangentAt(t, target) { return this.getTangent(t, target) }
}

function lines(points, options) {
  const geometry = new BufferGeometry().setFromPoints(points.map(point => new Vector3(...point)))
  const line = new Line(geometry, new LineDashedMaterial(options))
  line.computeLineDistances()
  return line
}

function disposeObject(root) {
  const geometries = new Set(), materials = new Set()
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry)
    for (const material of [object.material].flat().filter(Boolean)) materials.add(material)
  })
  geometries.forEach(geometry => geometry.dispose())
  materials.forEach(material => material.dispose())
}

function clearGroup(group) {
  disposeObject(group)
  group.clear()
}

function buildCabinet(group, cabinet, faucets) {
  const { width, height, depth } = cabinet
  const frame = new BoxGeometry(width, height, depth)
  const outline = new LineSegments(new EdgesGeometry(frame), new LineBasicMaterial({ color: '#809bb2', transparent: true, opacity: 0.65 }))
  frame.dispose()
  outline.position.y = height / 2
  group.add(outline)
  const floor = new Mesh(new BoxGeometry(width, 1.2, depth),
    new MeshStandardMaterial({ color: '#e0e9f0', roughness: 1 }))
  floor.position.y = -0.62
  group.add(floor)
  const spacing = 50
  const gridPoints = []
  for (let x = Math.ceil(-width / 2 / spacing) * spacing; x <= width / 2; x += spacing) {
    gridPoints.push(new Vector3(x, -0.004, -depth / 2), new Vector3(x, -0.004, depth / 2))
  }
  for (let z = Math.ceil(-depth / 2 / spacing) * spacing; z <= depth / 2; z += spacing) {
    gridPoints.push(new Vector3(-width / 2, -0.004, z), new Vector3(width / 2, -0.004, z))
  }
  group.add(new LineSegments(new BufferGeometry().setFromPoints(gridPoints),
    new LineBasicMaterial({ color: '#a4bacb', transparent: true, opacity: 0.75 })))
  const base = new AxesHelper(Math.min(width, depth) * 0.14)
  base.position.set(-width / 2, 0.5, depth / 2)
  group.add(base)
  if (faucets.length) {
    const countertop = new Shape()
    countertop.moveTo(-width / 2, -depth / 2)
    countertop.lineTo(width / 2, -depth / 2)
    countertop.lineTo(width / 2, depth / 2)
    countertop.lineTo(-width / 2, depth / 2)
    countertop.closePath()
    for (const faucet of faucets) {
      const [x, , z] = faucet.ports.in.position
      const radius = faucet.spec.size[0] * 0.26
      if (Math.abs(x) + radius > width / 2 || Math.abs(z) + radius > depth / 2) continue
      const hole = new Path()
      hole.absarc(x, -z, radius, 0, Math.PI * 2, true)
      countertop.holes.push(hole)
    }
    const top = new Mesh(new ShapeGeometry(countertop, 12),
      new MeshBasicMaterial({ color: '#b4cce0', opacity: 0.13, transparent: true, depthWrite: false }))
    top.rotation.x = -Math.PI / 2
    top.position.y = height
    group.add(top)
  }
}

function highlightBox(min, max, color) {
  const size = new Vector3(...max).sub(new Vector3(...min))
  const geometry = new BoxGeometry(...size.toArray())
  const lines = new LineSegments(new EdgesGeometry(geometry), new LineBasicMaterial({ color }))
  geometry.dispose()
  lines.position.copy(new Vector3(...min).add(new Vector3(...max)).multiplyScalar(0.5))
  return lines
}

function buildObstructions(group, obstructions) {
  const material = new MeshBasicMaterial({ color: '#b88b55', opacity: 0.16, transparent: true, depthWrite: false })
  for (const item of obstructions) {
    const mesh = new Mesh(new BoxGeometry(...item.size), material)
    mesh.position.set(item.position[0], item.position[1] + item.size[1] / 2, item.position[2])
    group.add(mesh, highlightBox(item.min, item.max, '#aa7d50'))
  }
  if (!obstructions.length) material.dispose()
}

export default function AssemblyViewport(props) {
  const { scene, cabinet, selection, mode, firstPort, workPoint, showWires, showFlow, snap, view, onView } = props
  const host = useRef(null)
  const engine = useRef(null)
  const overlays = useRef(new Map())
  const latest = useRef(props)
  latest.current = props
  const [error, setError] = useState('')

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

    const world = new Scene()
    world.background = new Color(CAD_COLOR)
    world.add(new AmbientLight('#f7fbff', 1.65))
    const sun = new DirectionalLight('#ffffff', 2.25)
    sun.position.set(-260, 900, 540)
    world.add(sun)
    const rim = new DirectionalLight('#cbdfff', 0.85)
    rim.position.set(540, 500, -450)
    world.add(rim)

    const camera = new PerspectiveCamera(39, 1, 0.6, 18000)
    const orbit = new OrbitControls(camera, renderer.domElement)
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

    function redraw() {
      frame = 0
      renderer.render(world, camera)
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
      const direction = {
        top: [0, 1, 0.001], front: [0, 0, 1], right: [1, 0, 0], iso: [0.78, 0.55, 1],
      }[preset]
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
    function pointerDown(event) {
      if (event.button !== 0) return
      startedAt = [event.clientX, event.clientY]
      handledDrag = gizmo.dragging || !!gizmo.axis
    }
    function pointerUp(event) {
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

    renderer.domElement.addEventListener('pointerdown', pointerDown)
    renderer.domElement.addEventListener('pointerup', pointerUp)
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
    buildCabinet(current.furniture, cabinet, scene.items.filter(item => item.countertop))
    buildObstructions(current.furniture, scene.obstructions)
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
    const bounds = new Box3()
    const warningIds = new Set(scene.diagnostics.flatMap(issue => [issue.id, issue.otherId]))
    for (const item of scene.items) {
      const model = makeComponentModel(item.type, item.spec)
      model.position.set(...item.placement.position)
      model.rotation.copy(item.rotation)
      model.userData.selection = { kind: 'component', id: item.id }
      bounds.expandByObject(model)
      if (showFlow) model.add(makeFlowMarks(item))
      const active = selection?.kind === 'component' && selection.id === item.id
      if (active) {
        model.add(highlightBox(item.bounds.min, item.bounds.max, '#0d77d2'))
        for (const volume of item.spec.serviceVolumes || []) {
          model.add(highlightBox(volume.min, volume.max, '#a0751d'))
        }
      } else if (warningIds.has(item.id)) {
        model.add(highlightBox(item.bounds.min, item.bounds.max, '#d16c2d'))
      }
      components.add(model)
      groups.set(item.id, model)
    }
    for (const route of Object.values(scene.routes)) {
      const active = selection?.kind === 'tube' && selection.id === route.edge.id
      if (route.locked && !(route.points?.length > 1)) continue
      const points = route.points?.length > 1 ? route.points : [route.start.position, route.end.position]
      let mesh
      if (route.valid) {
        const path = new RoutedCurve(points)
        const color = active ? '#0073d4' : route.locked ? '#305fa0' : route.start.id === 'conc' ? '#698296' : '#148c9e'
        const radius = route.profile.outerDiameter / 2
        const geometry = new TubeGeometry(path, points.length - 1, radius, 9, false)
        mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.48 }))
      } else {
        mesh = lines(points, { color: active ? '#b74028' : '#d36c42', dashSize: 5, gapSize: 4 })
      }
      mesh.userData.selection = { kind: 'tube', id: route.edge.id }
      pipeGroup.add(mesh)
    }
    if (showWires) for (const { start, end } of scene.wires) {
      pipeGroup.add(lines([start.position, end.position], {
        color: '#c48321', dashSize: 3, gapSize: 4, transparent: true, opacity: 0.78,
      }))
    }
    current.setBounds(bounds.expandByObject(pipeGroup))
    requestRender()
  }, [scene, cabinet, selection, showWires, showFlow])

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
    } else if (selection?.kind === 'tube' && workPoint != null) {
      const route = scene.routes[selection.id]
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
  }, [scene, selection, mode, workPoint, snap, showWires, showFlow])

  useEffect(() => {
    if (view) engine.current?.setView(view.preset)
  }, [view])

  useEffect(() => { engine.current?.requestRender() })

  const selectedItem = selection?.kind === 'component' ? scene.byId[selection.id] : null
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
        .filter(port => port.medium === 'water' || showWires)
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
      </div>
    </div>
  )
}
