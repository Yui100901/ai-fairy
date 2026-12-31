import { sampleModel } from '../atomic'
import {
  AnimationMixer, Box3, DirectionalLight, Group, HemisphereLight, Mesh, OrthographicCamera,
  Scene, ShaderMaterial, SkinnedMesh, Texture, Vector3, type AnimationClip, type BufferGeometry,
  type Material, type Object3D, type Skeleton,
} from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { Action, Gaze } from '../actions'
import type { avatar } from './vrm'
import { spatialScene } from './spatial'
import { framingFailure, invisibleModelFrame, playbackClip, type ModelInfo, type ModelSample, type ModelTake,
  type ModelView, type PlaybackSettings } from '../model3d'

function measure(root: Object3D, initial: ModelView | 'inspect') {
  const box = new Box3()
  const point = new Vector3()
  const yaw = initial === 'inspect' ? 0 : initial.yaw
  const angle = yaw * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  let left = Infinity, right = -Infinity
  let anchorX = 0, anchorZ = 0
  let axisX = 0, axisZ = 0, thickness = 0
  let clipped = false
  root.updateMatrixWorld(true)
  root.traverseVisible(node => {
    if (!(node instanceof Mesh)) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    if (!materials.some(m => {
      if (!m.visible) return false
      // Texture and vertex alpha can only lower glTF base opacity. MASK
      // discards strictly below the cutoff, never at equality.
      if (m.opacity < m.alphaTest || (m.transparent && m.opacity === 0)) {
        clipped = true
        return false
      }
      return true
    })) return
    // Ignore untrusted accessor min/max. Include the initial skin and morph
    // pose once, then keep the same pivot during animation and DPI changes.
    const count = node.geometry.getAttribute('position').count
    for (let i = 0; i < count; i++) {
      box.expandByPoint(node.getVertexPosition(i, point).applyMatrix4(node.matrixWorld))
      // Project the vertices, not the corners of the world box. Even a wide
      // diagonal can turn edge-on. Subtract the first point for offset models.
      if (left === Infinity) { anchorX = point.x; anchorZ = point.z }
      const dx = point.x - anchorX, dz = point.z - anchorZ
      const u = dx * cos + dz * sin
      left = Math.min(left, u)
      right = Math.max(right, u)
      // Also bound the distance from a line through the first two distinct
      // XZ points. This stays tight for vertical cards at any later yaw.
      if (!axisX && !axisZ && (dx || dz)) {
        const length = Math.hypot(dx, dz)
        axisX = dx / length
        axisZ = dz / length
      }
      thickness = Math.max(thickness, Math.abs(dx * axisZ - dz * axisX))
    }
  })
  const { x, y, z } = box.getSize(point)
  const diameter = Math.hypot(x, z)
  const span = Math.max(y, diameter)
  if (box.isEmpty() && clipped) throw new Error(invisibleModelFrame)
  if (box.isEmpty() || !Number.isFinite(span) || span < 1e-10 || span > 1e10) {
    throw new Error('模型没有可显示的网格，或尺寸异常。')
  }
  const scale = 1.55 / span
  const center = box.getCenter(point)
  const origin = (center.x - anchorX) * cos + (center.z - anchorZ) * sin
  function check(view: ModelView) {
    if (initial === 'inspect') return
    // Keep the same pivot through animation. For a new yaw use a conservative
    // bound, never re-sample a turning mesh or traverse it on every frame.
    const zoom = scale * view.zoom
    const visible = (lo: number, hi: number, offset: number) =>
      Math.min(1, offset + hi * zoom) - Math.max(-1, offset + lo * zoom)
    let width = visible(left - origin, right - origin, view.x)
    if (view.yaw !== yaw) {
      const radians = view.yaw * Math.PI / 180
      const c = Math.cos(radians), s = Math.sin(radians)
      const half = (Math.abs(c) * x + Math.abs(s) * z) / 2
      const along = Math.abs(c * axisX + s * axisZ) * diameter
      width = Math.min(visible(-half, half, view.x), (along + 2 * thickness) * zoom)
    }
    const height = visible(-y / 2, y / 2, -view.y)
    // One pixel in the default 160 CSS pixel orthographic preview.
    if (!(Math.min(width, height) * 80 >= 1)) throw new Error(framingFailure)
  }
  if (initial !== 'inspect') check(initial)
  return { center, scale, check }
}

export function resources(gltf: GLTF) {
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const skeletons = new Set<Skeleton>()
  for (const scene of gltf.scenes) scene.traverse(node => {
    if (node instanceof SkinnedMesh) skeletons.add(node.skeleton)
    if (!(node instanceof Mesh)) return
    geometries.add(node.geometry)
    for (const item of Array.isArray(node.material) ? node.material : [node.material]) {
      if (materials.has(item)) continue
      materials.add(item)
      if (item instanceof ShaderMaterial) {
        for (const { value } of Object.values(item.uniforms)) if (value instanceof Texture) textures.add(value)
      }
      for (const value of Object.values(item)) if (value instanceof Texture) textures.add(value)
    }
  })
  // Count typed array backing stores once. RGBA8 is a decoding estimate,
  // excluding mipmaps, driver allocations and render targets.
  const stores = new Set<ArrayBufferLike>()
  for (const geometry of geometries) {
    if (geometry.index) stores.add(geometry.index.array.buffer)
    const morph = Object.values(geometry.morphAttributes).flat()
    for (const attribute of [...Object.values(geometry.attributes), ...morph]) {
      if (attribute) stores.add(attribute.array.buffer)
    }
  }
  const images = new Set([...textures].map(texture => texture.image))
  let estimatedBytes = [...stores].reduce((n, store) => n + store.byteLength, 0)
  for (const image of images) {
    if (image && typeof image === 'object' && 'width' in image && 'height' in image
      && typeof image.width === 'number' && typeof image.height === 'number') {
      estimatedBytes += image.width * image.height * 4
    }
  }
  return {
    geometries: geometries.size, textures: textures.size, estimatedBytes,
    checkAlpha: [...materials].some(m => m.alphaTest > 0 || m.transparent),
    dispose() {
      for (const items of [materials, geometries, textures, skeletons]) {
        items.forEach(item => item.dispose())
        items.clear()
      }
    },
  }
}

type Human = Pick<ReturnType<typeof avatar>, 'pose' | 'animated' | 'advance'> & Partial<ReturnType<typeof avatar>>

export function stage(gltf: GLTF, model: ModelInfo, human?: Human, initial: ModelView | 'inspect' = model.view) {
  const { center, scale, check } = measure(gltf.scene, initial)
  const world = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  camera.position.z = 10
  const sun = new DirectionalLight(0xffffff, 2)
  sun.position.set(2, 4, 5)
  const pivot = new Group()
  const origin = new Group()
  origin.position.copy(center).negate()
  origin.add(gltf.scene)
  pivot.add(origin)
  world.add(pivot, sun, new HemisphereLight(0xffffff, 0xdadcf8, 1.8))

  const mixer = new AnimationMixer(gltf.scene)
  let playing: AnimationClip | undefined
  let still = false
  let auditioning = false
  let tracking = false
  let take: ModelTake | undefined
  let expressionPose: Action = 'idle'
  let disposed = false

  // GLTFLoader can rewrite a repeated name to "hand_1". Count original
  // labels first so the app never picks an arbitrary side of the model.
  function uniqueNode(name: string) {
    let found: Object3D | undefined
    let matches = 0
    gltf.scene.traverse(node => {
      const source = gltf.parser?.associations?.get(node)?.nodes
      const label = source === undefined ? undefined : gltf.parser.json.nodes?.[source]?.name
      if (label === name || node.name === name) {
        found = node
        matches++
      }
    })
    return matches === 1 ? found : undefined
  }
  let previousGaze: Gaze | undefined
  let spatial: ReturnType<typeof spatialScene> | undefined
  return {
    world, camera,
    get spatial() {
      if (!disposed) return spatial ??= spatialScene(gltf, camera, () => disposed, human?.bone)
    },
    project(name: string) {
      if (disposed || !name || name.length > 101) return
      const target = name.startsWith('bone:') ? human?.bone?.(name.slice(5)) : uniqueNode(name.replace(/^node:/, ''))
      if (!target) return
      let inside = false
      for (let node: Object3D | null = target; node; node = node.parent) {
        if (!node.visible) return
        if (node === gltf.scene) inside = true
      }
      if (!inside) return
      camera.updateMatrixWorld()
      const position = target.getWorldPosition(new Vector3()).project(camera)
      if (![position.x, position.y, position.z].every(v => Math.abs(v) <= 1)) return
      return { x: (1 + position.x) / 2, y: (1 - position.y) / 2 }
    },
    get animated() { return !still && (human?.animated === true || !!playing && playing.duration > 0) },
    update(action: Action, settings?: PlaybackSettings, reduced = false, selected?: ModelTake) {
      const view = settings?.view ?? model.view
      check(view)
      pivot.rotation.y = view.yaw * Math.PI / 180
      pivot.scale.setScalar(view.zoom * scale)
      pivot.position.set(view.x, -view.y, 0)
      const { index, audition } = selected && settings?.previewClip === undefined
        ? { index: selected.clip?.index, audition: false } : playbackClip(model, action, settings)
      if (audition && index === undefined) reduced = true
      const clip = index === undefined ? undefined : gltf.animations[index]
      if (selected && index !== undefined && !clip) throw Error('模型片段已更换。')
      const restart = clip !== playing || reduced !== still || audition !== auditioning || selected !== take
      take = audition ? undefined : selected
      if (restart) mixer.stopAllAction()
      tracking = !take && !audition && !reduced && action === 'idle' && Math.cos(pivot.rotation.y) > .1
      previousGaze = undefined
      expressionPose = audition ? 'idle' : action
      human?.protect?.(clip)
      human?.pose(expressionPose, !!clip)
      if (!restart) return
      auditioning = audition
      still = reduced
      playing = clip
      if (playing) {
        const motion = mixer.clipAction(playing).reset().play()
        if (take?.clip) {
          motion.paused = true
          motion.time = sampleModel(model, take.clip, { elapsedMs: 0 }) / 1000
        }
        mixer.update(0)
      }
    },
    seek(sample: ModelSample) {
      if (disposed || !take) return
      if (take.clip && playing) {
        const time = sampleModel(model, take.clip, sample)
        const motion = mixer.clipAction(playing)
        motion.time = Math.min(playing.duration, time / 1000)
        mixer.update(0)
      }
      human?.pose(expressionPose, !!playing, sample.gaze, sample.expression)
      human?.advance(0, false)
    },
    advance(delta: number, physics = true, gaze?: Gaze) {
      if (take) return
      if (tracking && human && (previousGaze?.x !== gaze?.x || previousGaze?.y !== gaze?.y)) {
        previousGaze = gaze
        human.pose('idle', !!playing, gaze)
      }
      if (!still && playing && delta > 0) mixer.update(Math.min(1, delta))
      human?.advance(still ? 0 : delta, physics && !still)
    },
    dispose() {
      disposed = true
      spatial = undefined
      human?.clear?.()
      take = undefined
      mixer.stopAllAction()
      mixer.uncacheRoot(gltf.scene)
      world.clear()
      origin.clear()
      playing = undefined
    },
  }
}
