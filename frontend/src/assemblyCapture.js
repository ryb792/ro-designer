import {
  Box3, Group, OrthographicCamera, PerspectiveCamera, SRGBColorSpace, Vector3, WebGLRenderer,
} from 'three'
import {
  createAssemblyWorld, disposeObject, populateAssemblyFurniture, populateAssemblyModels,
  populateAssemblyRoutes, VIEW_DIRECTIONS,
} from './assemblyScene.js'
import { frameBox } from './view3d.js'

export const ASSEMBLY_VIEW_LABELS = {
  iso: '等轴总览',
  front: '正视图',
  top: '俯视图',
  right: '右视图',
  current: '当前视角',
}

const WIDTH = 1400
const HEIGHT = 950
const FRAME_FILL = 0.86
const ISO_DIRECTION = [1, 1, 1]

function currentDirection(camera) {
  const direction = camera?.direction
  if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite)) return null
  const vector = new Vector3(...direction)
  return vector.lengthSq() ? vector : null
}

function projectionRange(parts, axis) {
  let min = Infinity, max = -Infinity
  const center = new Vector3(), half = new Vector3()
  for (const box of parts) {
    box.getCenter(center)
    box.getSize(half).multiplyScalar(0.5)
    const middle = center.dot(axis)
    const extent = Math.abs(axis.x) * half.x + Math.abs(axis.y) * half.y + Math.abs(axis.z) * half.z
    min = Math.min(min, middle - extent)
    max = Math.max(max, middle + extent)
  }
  return { midpoint: (min + max) / 2, radius: (max - min) / 2 }
}

export function createAssemblyViewCamera(bounds, view, aspect, currentCamera, parts = [bounds]) {
  const direction = view === 'current' ? currentDirection(currentCamera) : null
  const size = bounds.getSize(new Vector3())
  const span = Math.max(1, size.length())
  if (direction) {
    const fov = currentCamera.fov >= 15 && currentCamera.fov <= 85 ? currentCamera.fov : 39
    const camera = new PerspectiveCamera(fov, aspect, 0.2, span + 100)
    const { target, position, distance } = frameBox(bounds, camera, direction, 30)
    camera.position.copy(position)
    camera.far = distance + span + 100
    camera.lookAt(target)
    camera.updateProjectionMatrix()
    return camera
  }

  const coordinates = view === 'top' ? [0, 1, 0]
    : view === 'iso' || view === 'current' ? ISO_DIRECTION : VIEW_DIRECTIONS[view]
  const backward = new Vector3(...coordinates).normalize()
  const up = view === 'top' ? new Vector3(0, 0, -1) : new Vector3(0, 1, 0)
  const right = new Vector3().crossVectors(up, backward).normalize()
  const vertical = new Vector3().crossVectors(backward, right)
  const horizontalRange = projectionRange(parts, right)
  const verticalRange = projectionRange(parts, vertical)
  const height = Math.max(verticalRange.radius, horizontalRange.radius / aspect, 1) / FRAME_FILL
  const width = height * aspect
  const distance = span + 100
  const camera = new OrthographicCamera(-width, width, height, -height, 0.2, distance * 2)
  const center = bounds.getCenter(new Vector3())
  camera.up.copy(up)
  center.addScaledVector(right, horizontalRange.midpoint - center.dot(right))
  center.addScaledVector(vertical, verticalRange.midpoint - center.dot(vertical))
  camera.position.copy(center).addScaledVector(backward, distance)
  camera.lookAt(center)
  return camera
}

export function captureAssemblyViews({ scene, cabinet, views, currentCamera, showFlow, showWires }) {
  const selected = [...new Set(views)].filter(view => Object.hasOwn(ASSEMBLY_VIEW_LABELS, view))
  if (!selected.length) return []
  const renderer = new WebGLRenderer({
    antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power',
  })
  let world
  try {
    renderer.setSize(WIDTH, HEIGHT, false)
    renderer.outputColorSpace = SRGBColorSpace
    world = createAssemblyWorld()
    const furniture = new Group()
    const components = new Group()
    const pipes = new Group()
    world.add(furniture, components, pipes)
    populateAssemblyFurniture(furniture, scene, cabinet)
    populateAssemblyModels(components, scene, { showFlow, showWarnings: false })
    populateAssemblyRoutes(pipes, scene, { showWires })
    const parts = [...furniture.children, ...components.children, ...pipes.children]
      .map(object => new Box3().setFromObject(object)).filter(box => !box.isEmpty())
    const bounds = parts.reduce((result, box) => result.union(box), new Box3())
    return selected.map(id => {
      const camera = createAssemblyViewCamera(bounds, id, WIDTH / HEIGHT, currentCamera, parts)
      renderer.render(world, camera)
      const dataUrl = renderer.domElement.toDataURL('image/png')
      if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('三维装配图生成失败')
      const label = id === 'current' && !currentDirection(currentCamera) ? '默认等轴视角' : ASSEMBLY_VIEW_LABELS[id]
      return { id, label, data_url: dataUrl }
    })
  } finally {
    if (world) disposeObject(world)
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
