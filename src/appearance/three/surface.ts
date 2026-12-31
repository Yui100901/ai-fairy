import {
  BackSide, DoubleSide, Matrix4, Mesh, Raycaster, SkinnedMesh, Texture, Triangle, Vector2, Vector3,
  type Material, type Object3D, type OrthographicCamera,
} from 'three'
import { hitThreshold } from '../frame'

interface TriangleHit {
  mesh: Mesh
  indices: [number, number, number]
  weights: Vector3
  point: Vector3
}

interface Samples {
  ctx?: CanvasRenderingContext2D | null
  last?: { image: object; x: number; y: number; data: Uint8ClampedArray }
}

function texel(texture: Texture, hit: TriangleHit, channel: 1 | 3, samples: Samples) {
  const { mesh, indices, weights } = hit
  const uv = mesh.geometry.getAttribute('uv' + (texture.channel || ''))
  const image = texture.image as { width: number; height: number; data?: Uint8Array } | undefined
  if (!uv || !image?.width || !image.height) return 1
  const point = new Vector2()
  for (const [i, index] of indices.entries()) {
    point.addScaledVector(new Vector2(uv.getX(index), uv.getY(index)), weights.getComponent(i))
  }
  if (texture.matrixAutoUpdate) texture.updateMatrix()
  texture.transformUv(point)
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(point.x * image.width)))
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(point.y * image.height)))
  if (image.data) return (image.data[(y * image.width + x) * 4 + channel] ?? 255) / 255
  // Imported textures come from in-memory ImageBitmaps. Read a single texel
  // without retaining a decoded copy per image or exposing the source.
  if (samples.ctx === undefined) {
    const scratch = document.createElement('canvas')
    scratch.width = scratch.height = 1
    samples.ctx = scratch.getContext('2d', { willReadFrequently: true })
  }
  const { ctx, last } = samples
  if (!ctx) return 1
  if (last && last.image === image && last.x === x && last.y === y) return last.data[channel]! / 255
  try {
    ctx.clearRect(0, 0, 1, 1)
    ctx.drawImage(image as ImageBitmap, x, y, 1, 1, 0, 0, 1, 1)
    const { data } = ctx.getImageData(0, 0, 1, 1)
    samples.last = { image, x, y, data }
    return data[channel]! / 255
  } catch {
    // Fail closed on unreadable foreground material.
    return 1
  }
}

type Mapped = Material & { map?: Texture | null; alphaMap?: Texture | null }
function visible(material: Mapped, hit: TriangleHit, samples: Samples) {
  if (!material.transparent && !material.alphaTest) return true
  let alpha = material.opacity
  const colors = hit.mesh.geometry.getAttribute('color')
  if (material.vertexColors && colors?.itemSize === 4) {
    alpha *= hit.indices.reduce((sum, index, i) => sum + colors.getW(index) * hit.weights.getComponent(i), 0)
  }
  if (material.map) alpha *= texel(material.map, hit, 3, samples)
  if (material.alphaMap) alpha *= texel(material.alphaMap, hit, 1, samples)
  return alpha >= material.alphaTest && (!material.transparent || alpha * 255 >= hitThreshold)
}

export function skinOwner({ mesh, indices, weights }: TriangleHit) {
  if (!(mesh instanceof SkinnedMesh)) return
  const joints = mesh.geometry.getAttribute('skinIndex')
  const skin = mesh.geometry.getAttribute('skinWeight')
  if (!joints || !skin) return
  const totals = new Map<number, number>()
  for (const [i, vertex] of indices.entries()) {
    for (let j = 0; j < 4; j++) {
      const joint = joints.getComponent(vertex, j)
      const weight = skin.getComponent(vertex, j) * weights.getComponent(i)
      totals.set(joint, (totals.get(joint) ?? 0) + weight)
    }
  }
  let max = 0, owner: Object3D | undefined
  for (const [joint, value] of totals) {
    if (value > max) {
      owner = mesh.skeleton.bones[joint]
      max = value
    }
  }
  return owner
}

// One ray, one surviving triangle. Avoid stale rest-pose bounding boxes and
// an unbounded list of intersections in densely layered or overlapping GLBs.
export function surfaceAt(root: Object3D, camera: OrthographicCamera, u: number, v: number) {
  const ray = new Raycaster()
  ray.setFromCamera(new Vector2(2 * u - 1, 1 - 2 * v), camera)
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), point = new Vector3()
  let nearest: TriangleHit | undefined
  let distance = camera.far
  const samples: Samples = {}
  root.traverseVisible(node => {
    if (!(node instanceof Mesh) || !node.layers.test(camera.layers) || node.matrixWorld.determinant() === 0) return
    const mesh: Mesh = node
    const { geometry, material, matrixWorld } = mesh
    const { index, drawRange } = geometry
    const position = geometry.getAttribute('position')
    const count = index?.count ?? position.count
    const local = ray.ray.clone().applyMatrix4(new Matrix4().copy(matrixWorld).invert())
    const dynamic = mesh instanceof SkinnedMesh || !!mesh.morphTargetInfluences?.length
    // Cache repeated triangle indices only for this pose. Keep the scratch
    // buffer bounded even for sparsely addressed untrusted accessors.
    const cache = dynamic && index ? new Float64Array(3 * Math.min(131072, position.count)).fill(NaN) : undefined
    function vertex(i: number, target: Vector3) {
      if (!dynamic) return target.fromBufferAttribute(position, i)
      const offset = 3 * i
      if (!cache || offset >= cache.length) return mesh.getVertexPosition(i, target)
      if (!Number.isNaN(cache[offset])) return target.fromArray(cache, offset)
      mesh.getVertexPosition(i, target).toArray(cache, offset)
      return target
    }
    function scan(mat: Material | undefined, start: number, end: number) {
      if (!mat?.visible || (mat.transparent && mat.opacity <= 0)) return
      const stop = Math.min(end, count, drawRange.start + drawRange.count)
      for (let i = Math.max(start, drawRange.start); i + 2 < stop; i += 3) {
        const ia = index ? index.getX(i) : i
        const ib = index ? index.getX(i + 1) : i + 1
        const ic = index ? index.getX(i + 2) : i + 2
        vertex(ia, a)
        vertex(ib, b)
        vertex(ic, c)
        const front = mat.side !== BackSide
        if (!local.intersectTriangle(front ? a : c, b, front ? c : a, mat.side !== DoubleSide, point)) continue
        const world = point.clone().applyMatrix4(matrixWorld)
        const depth = world.distanceTo(ray.ray.origin)
        if (!(depth >= camera.near && depth <= distance) || (nearest && depth === distance)) continue
        const weights = Triangle.getBarycoord(point, a, b, c, new Vector3())
        if (!weights) continue
        const hit: TriangleHit = { mesh, point: world, indices: [ia, ib, ic], weights }
        if (!visible(mat, hit, samples)) continue
        nearest = hit
        distance = depth
      }
    }
    if (Array.isArray(material)) {
      for (const group of geometry.groups) scan(material[group.materialIndex ?? 0], group.start, group.start + group.count)
    } else scan(material, 0, count)
  })
  return nearest
}
