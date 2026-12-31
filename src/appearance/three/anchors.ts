import { Bone, Mesh, SkinnedMesh, type Object3D } from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { validSpatialTarget, type SpatialTarget, type SpatialZone } from '../spatial'

function sideOf(words: string) {
  const left = /\b(?:l|left)\b|左/.test(words)
  const right = /\b(?:r|right)\b|右/.test(words)
  return left === right ? undefined : left ? 'left' : 'right'
}

function tokens(label: string) {
  return label.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/^mixamorig/, '').replace(/[^a-z\u3400-\u9fff]+/g, ' ')
}

const parts: [RegExp, string, number, boolean?][] = [
  [/\b(?:ear|ears)\b|耳朵?/, 'ear', 90, true],
  [/\bcheek\b|脸颊|臉頰/, 'cheek', 85, true],
  [/\bhorn\b|犄角|兽角/, 'horn', 90, true],
  [/\bwing\b|翅膀|羽翼/, 'wing', 90, true],
  [/\b(?:bag|pouch|satchel|backpack)\b|邮袋|挎包|背包/, 'bag', 90],
  [/\btail\b|尾巴?/, 'tail', 90],
  [/\bcrown\b|头顶|头冠/, 'crown', 85],
  [/\b(?:hand|palm|wrist)\b|手掌|手首|手腕/, 'hand', 80, true],
  [/\b(?:foot|toe|toes|ankle)\b|脚|足/, 'foot', 80, true],
  [/\b(?:arm|forearm|upperarm|lowerarm|elbow)\b|腕|前臂|胳膊/, 'arm', 60, true],
  [/\b(?:leg|upperleg|lowerleg|thigh|shin|calf|knee)\b|大腿|小腿|膝/, 'leg', 60, true],
  [/\b(?:head|face|skull)\b|头部|頭|脑袋|脸部/, 'head', 70],
  [/\b(?:chest|upperchest)\b|胸/, 'chest', 40],
  [/\b(?:hips|spine|pelvis|body|torso)\b|骨盆|脊柱|身体|躯干/, 'body', 10],
]

// Prefer original glTF indices over synthesized names from GLTFLoader. A
// repeated label has no node: alias, even if the loader appended "_1".
export function anchors(gltf: GLTF, bone?: (name: string) => Object3D | undefined) {
  const root = gltf.scene
  const labels = new Map<Object3D, string>()
  const keys = new Map<Object3D, string>([[root, 'root']])
  const byKey = new Map<string, Object3D>([['root', root]])
  const names = new Map<string, Object3D | null>()
  const weightedMeshes: SkinnedMesh[] = []
  const surfaces = new Set<Object3D>()
  function mark(node?: Object3D) {
    for (let n = node; n && n !== root && !surfaces.has(n); n = n.parent ?? undefined) surfaces.add(n)
  }
  root.traverse(node => {
    if (node === root) return
    if (node instanceof Mesh) mark(node)
    if (node instanceof SkinnedMesh) weightedMeshes.push(node)
    const index = gltf.parser?.associations?.get(node)?.nodes
    const source = index === undefined ? undefined : gltf.parser.json.nodes?.[index]
    const name = gltf.parser ? source?.name : node.name
    if (typeof index === 'number' && validSpatialTarget('index:' + index)) {
      const key = 'index:' + index
      keys.set(node, key)
      byKey.set(key, node)
      const meshName = gltf.parser.json.meshes?.[source?.mesh]?.name
      labels.set(node, name || meshName || '#' + index)
    }
    if (typeof name === 'string' && validSpatialTarget('node:' + name)) {
      names.set(name, names.has(name) ? null : node)
      labels.set(node, name)
    }
  })
  for (const [name, node] of names) {
    if (!node) continue
    const key = 'node:' + name
    keys.set(node, key)
    byKey.set(key, node)
  }
  if (bone) {
    const humanBones = gltf.parser?.json.extensions?.VRMC_vrm?.humanoid?.humanBones ?? {}
    for (const name of Object.keys(humanBones)) {
      const node = bone(name)
      if (!node || !keys.has(node)) continue
      const key = 'bone:' + name
      keys.set(node, key)
      byKey.set(key, node)
    }
  }

  // Only the authoring catalog and explicit helper volumes need the full
  // influence map. A regular contact reads weights on just one triangle.
  let indexed = false
  function hasSurface(node: Object3D) {
    if (!indexed && node !== root && !surfaces.has(node)) {
      for (const mesh of weightedMeshes) {
        const weights = mesh.geometry.getAttribute('skinWeight')
        const joints = mesh.geometry.getAttribute('skinIndex')
        if (!weights || !joints) continue
        const used = new Set<number>()
        for (let i = 0; i < weights.count; i++) {
          for (let j = 0; j < 4; j++) {
            if (weights.getComponent(i, j) > 0) used.add(joints.getComponent(i, j))
          }
        }
        for (const joint of used) mark(mesh.skeleton.bones[joint])
      }
      indexed = true
    }
    return surfaces.has(node)
  }
  function info(node: Object3D): SpatialTarget {
    const target = keys.get(node)!
    const kind = target === 'root' ? 'root' : target.startsWith('bone:') ? 'bone'
      : node instanceof Bone ? 'joint' : node instanceof Mesh ? 'mesh' : 'node'
    const label = kind === 'bone' ? target.slice(5) : labels.get(node) ?? target
    return { target, label: typeof label === 'string' ? label.slice(0, 192) : target, kind, surface: hasSurface(node) }
  }
  let catalog: SpatialTarget[] | undefined
  function targets() {
    return catalog ??= Array.from(keys.keys(), info)
  }
  function suggest() {
    const choices = targets().filter(t => t.surface).sort((a, b) => Number(b.kind === 'bone') - Number(a.kind === 'bone'))
    const result: SpatialZone[] = []
    for (const { target, label } of choices) {
      const words = tokens(label)
      const part = parts.find(([pattern]) => pattern.test(words))
      if (!part) continue
      const [, id, priority, paired] = part
      let side = sideOf(words)
      let parent = byKey.get(target)?.parent
      while (paired && !side && parent && parent !== root) {
        if (keys.has(parent)) side = sideOf(tokens(info(parent).label))
        parent = parent.parent
      }
      if (paired && !side) continue
      const partId = paired ? id + '-' + side : id
      const base = ['head', 'ear', 'cheek', 'horn', 'crown'].includes(id) ? 'head' : 'body'
      result.push({ id: 'auto-' + partId + '-' + (result.length + 1), partId, target,
        priority, base, accepts: ['touch'] })
      if (result.length >= 64) break
    }
    return result
  }
  return { keys, byKey, hasSurface, targets, info, suggest }
}
