import { Euler, Matrix4, Vector3, type Object3D, type OrthographicCamera } from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { SpatialGuide, SpatialScene, SpatialVolume, SpatialZone } from '../spatial'
import { anchors } from './anchors'
import { skinOwner, surfaceAt } from './surface'

function attached(node: Object3D | undefined, root: Object3D): node is Object3D {
  for (let n = node; n; n = n.parent ?? undefined) {
    if (!n.visible) return false
    if (n === root) return true
  }
  return false
}

function transform(node: Object3D, volume: SpatialVolume) {
  const [x, y, z] = volume.rotation
  const rad = Math.PI / 180
  const orientation = new Matrix4().makeRotationFromEuler(new Euler(x * rad, y * rad, z * rad))
  return orientation.setPosition(...volume.offset).premultiply(node.matrixWorld)
}

function contains(node: Object3D, volume: SpatialVolume, point: Vector3) {
  const matrix = transform(node, volume)
  if (matrix.determinant() === 0) return false
  const p = point.clone().applyMatrix4(matrix.invert())
  const [x, y, z] = volume.size
  if (volume.shape === 'ellipsoid') return (p.x / x) ** 2 + (p.y / y) ** 2 + (p.z / z) ** 2 <= 1
  if (volume.shape === 'capsule') p.y = Math.max(0, Math.abs(p.y) - y)
  return p.lengthSq() <= x * x
}

function outlines(volume: SpatialVolume) {
  const [rx, ry, rz] = volume.size
  const y = volume.shape === 'ellipsoid' ? ry : rx
  const z = volume.shape === 'ellipsoid' ? rz : rx
  const h = volume.shape === 'capsule' ? ry : 0
  const angles = Array.from({ length: 33 }, (_, i) => i * Math.PI / 16)
  const meridian = (side: boolean) => angles.flatMap((angle, i) => {
    const a = Math.cos(angle) * (side ? z : rx)
    const b = Math.sin(angle) * y
    const point = (shift: number) => new Vector3(side ? 0 : a, b + shift, side ? a : 0)
    if (h && i === 16) return [point(h), point(-h)]
    if (h && i === 32) return [point(-h), point(h)]
    return [point(i < 16 ? h : -h)]
  })
  const ring = (shift: number) => angles.map(a => new Vector3(Math.sin(a) * rx, shift, Math.cos(a) * z))
  return [meridian(false), meridian(true), ring(h), ...(h ? [ring(-h)] : [])]
}

export function spatialScene(gltf: GLTF, camera: OrthographicCamera, disposed: () => boolean,
  bone?: (name: string) => Object3D | undefined): SpatialScene {
  const root = gltf.scene
  const { keys, byKey, hasSurface, targets, suggest, info } = anchors(gltf, bone)
  function sync() {
    root.updateWorldMatrix(true, false)
    root.updateMatrixWorld(true)
    camera.updateMatrixWorld()
  }
  function project(position: Vector3) {
    const p = position.project(camera)
    return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 }
  }
  function nearest(node?: Object3D) {
    for (let n = node; n && n !== root; n = n.parent ?? undefined) {
      if (keys.has(n)) return n
    }
  }
  function guide(target: string, volume?: SpatialVolume, skeleton?: boolean) {
    const result: SpatialGuide = { joints: [], outlines: [] }
    if (disposed()) return result
    sync()
    const node = byKey.get(target)
    if (attached(node, root)) {
      const matrix = volume ? transform(node, volume) : node.matrixWorld
      result.center = project(new Vector3().setFromMatrixPosition(matrix))
      if (volume) result.outlines = outlines(volume).map(line => line.map(p => project(p.applyMatrix4(matrix))))
    }
    if (skeleton) {
      for (const [joint, key] of keys) {
        if (joint === root || !attached(joint, root)) continue
        const parent = nearest(joint.parent ?? undefined)
        result.joints.push({ target: key, point: project(new Vector3().setFromMatrixPosition(joint.matrixWorld)),
          parent: parent ? project(new Vector3().setFromMatrixPosition(parent.matrixWorld)) : undefined })
      }
    }
    return result
  }
  return {
    targets: () => disposed() ? [] : targets(),
    resolve(target) {
      const node = byKey.get(target)
      return !disposed() && node ? info(node) : undefined
    },
    suggest: () => disposed() ? [] : suggest(),
    radius(target) {
      const node = byKey.get(target)
      if (!node || disposed()) return .1
      const scale = node.getWorldScale(new Vector3())
      return Math.min(1e6, .15 / Math.max(1e-10, Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)))
    },
    guide,
    pick(u, v, zones) {
      if (disposed() || !(u >= 0 && u < 1 && v >= 0 && v < 1)) return
      sync()
      // Resolve occlusion first. Even a surface with no binding blocks
      // those behind it. Only the front triangle can contribute a part.
      const hit = surfaceAt(root, camera, u, v)
      if (!hit) return
      const owner = skinOwner(hit)
      const selected = nearest(owner) ?? nearest(hit.mesh) ?? root
      let chosen: SpatialZone | undefined
      for (const zone of zones) {
        if (chosen && chosen.priority >= zone.priority) continue
        const node = byKey.get(zone.target)
        if (!attached(node, root)) continue
        const belongs = node !== root && (attached(hit.mesh, node) || attached(owner, node))
        if (zone.volume) {
          if (!contains(node, zone.volume, hit.point)) continue
          // Empty helpers can describe skin on another mesh. A real joint,
          // however, must never steal a foreground limb from its owner.
          if (!belongs && hasSurface(node)) continue
        } else if (!belongs) continue
        chosen = zone
      }
      return {
        zone: chosen, target: keys.get(selected)!,
        local: selected.worldToLocal(hit.point.clone()).toArray(),
        root: root.worldToLocal(hit.point.clone()).toArray(),
        via: chosen?.volume ? 'volume' : owner ? 'skin' : 'surface',
      }
    },
  }
}
