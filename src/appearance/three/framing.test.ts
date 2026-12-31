import { AnimationClip, Box3, Mesh, QuaternionKeyframeTrack, Vector3 } from 'three'
import { expect, it, vi } from 'vitest'
import { autoView, type ModelInfo } from '../model3d'
import { loadGlb } from './load'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const model: ModelInfo = { type: 'glb', assetId: 0, view: autoView, clips: {}, animations: [], expressions: [] }

it.each([
  [1, 1, 1], [0.000001, 0.000001, 0.000001],
])('centres offset geometry at scale (%s,%s,%s) once and restores its initial frame', async (x, y, z) => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ mesh: 0, translation: [32, -8, 6], scale: [x, y, z] }],
  }))
  const mesh = gltf.scene.children[0] as Mesh
  const sampled = vi.spyOn(mesh, 'getVertexPosition')
  const original = mesh.matrix.clone()
  const subject = stage(gltf, model)
  const frame = () => {
    subject.world.updateMatrixWorld(true)
    return new Box3().setFromObject(mesh)
  }
  subject.update('idle')
  const initial = frame()
  const size = initial.getSize(new Vector3())
  expect(initial.getCenter(new Vector3()).length()).toBeLessThan(1e-6)
  expect(Math.max(size.x, size.y)).toBeCloseTo(1.55)
  expect(sampled).toHaveBeenCalledTimes(3)
  for (let yaw = 0; yaw <= 180; yaw += 5) {
    const update = () => subject.update('touched', { packId: 'test', view: { yaw, zoom: 0.5, x: 0.2, y: -0.4 } })
    if (yaw === 90) {
      expect(update).toThrow(/比例过于极端/)
      continue
    }
    update()
    const center = frame().getCenter(new Vector3())
    expect(center.x).toBeCloseTo(0.2)
    expect(center.y).toBeCloseTo(0.4)
  }
  expect(frame().getSize(new Vector3()).x).toBeCloseTo(size.x / 2)
  subject.update('idle')
  expect(frame().equals(initial)).toBe(true)
  expect(mesh.matrix.equals(original)).toBe(true)
  expect(sampled).toHaveBeenCalledTimes(3)
  subject.dispose()
  resources(gltf).dispose()
  close()
})

function projectedWidth(scene: ReturnType<typeof stage>, mesh: Mesh) {
  scene.world.updateMatrixWorld(true)
  scene.camera.updateMatrixWorld(true)
  const x = [0, 1, 2].map(i => mesh.getVertexPosition(i, new Vector3())
    .applyMatrix4(mesh.matrixWorld).project(scene.camera).x)
  return (Math.max(...x) - Math.min(...x)) * 80
}

it.each([90, -90, 45])('measures the actual authored projection of a rotated plane at %s degrees', async yaw => {
  const angle = (90 - yaw) * Math.PI / 360
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ mesh: 0, rotation: [0, Math.sin(angle), 0, Math.cos(angle)] }], animations: [],
  }))
  const edge = { ...model, view: { ...autoView, yaw } }
  // Even an oblique plane with large X and Z extents can turn edge-on.
  expect(() => stage(gltf, edge)).toThrow(/比例过于极端/)
  const inspected = stage(gltf, edge, undefined, 'inspect')
  inspected.update('idle')
  expect(projectedWidth(inspected, gltf.scene.children[0] as Mesh)).toBeLessThan(1e-6)
  inspected.update('idle', { packId: 'test', view: { ...autoView, yaw: yaw - 90 } })
  expect(projectedWidth(inspected, gltf.scene.children[0] as Mesh)).toBeCloseTo(124)
  inspected.dispose()
  const live = stage(gltf, edge, undefined, { ...autoView, yaw: yaw - 90 })
  expect(() => live.update('idle')).toThrow(/比例过于极端/)
  live.dispose()
  resources(gltf).dispose()
  close()
})

it.each([90, -90])('accepts a YZ plane facing the camera at %s degrees and honours a local override', async yaw => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ mesh: 0, scale: [.75, 1, 1], rotation: [0, -Math.sin(yaw * Math.PI / 360), 0, Math.SQRT1_2] }],
    animations: [],
  }))
  const mesh = gltf.scene.children[0] as Mesh
  const author = { ...model, view: { ...autoView, yaw } }
  const scene = stage(gltf, author)
  scene.update('idle')
  expect(projectedWidth(scene, mesh)).toBeCloseTo(93)
  expect(() => scene.update('idle', { packId: 'test', view: autoView })).toThrow(/比例过于极端/)
  scene.update('idle')
  expect(projectedWidth(scene, mesh)).toBeCloseTo(93)
  scene.dispose()
  const local = stage(gltf, model, undefined, author.view)
  local.update('idle', { packId: 'test', view: author.view })
  expect(projectedWidth(local, mesh)).toBeCloseTo(93)
  expect(() => local.update('idle')).toThrow(/比例过于极端/)
  local.dispose()
  resources(gltf).dispose()
  close()
})

it('tests the effective zoom, without re-measuring a transient turn of the animated mesh', async () => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ mesh: 0, name: 'card', scale: [.0075, 1, 1] }],
  }))
  const mesh = gltf.scene.children[0] as Mesh
  const view = { ...autoView, zoom: 2 }
  expect(() => stage(gltf, model)).toThrow(/比例过于极端/)
  const turn = new QuaternionKeyframeTrack('card.quaternion', [0, .5, 1],
    [0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 0, 0, 0, 1])
  gltf.animations = [new AnimationClip('Turn', 1, [turn])]
  const animated = { ...model, animations: [{ name: 'Turn', duration: 1 }], clips: { idle: 0 } }
  const scene = stage(gltf, animated, undefined, view)
  const settings = { packId: 'test', view }
  scene.update('idle', settings)
  expect(scene.animated).toBe(true)
  expect(projectedWidth(scene, mesh)).toBeCloseTo(1.86)
  expect(() => scene.update('idle', { packId: 'test', view: { ...view, x: 1 } })).toThrow(/比例过于极端/)
  scene.advance(.5)
  expect(projectedWidth(scene, mesh)).toBeLessThan(1e-6)
  scene.update('idle', settings)
  scene.advance(.5)
  expect(projectedWidth(scene, mesh)).toBeCloseTo(1.86)
  scene.dispose()
  resources(gltf).dispose()
  close()
})

it.each([
  [0.001, 120, 1], [150, 0.3, 1],
])('rejects an extreme aspect ratio before WebGL startup (%s,%s,%s)', async (x, y, z) => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ mesh: 0, scale: [x, y, z] }],
  }))
  expect(() => stage(gltf, model)).toThrow(/比例过于极端/)
  resources(gltf).dispose()
  close()
})

it('reports empty or unrenderable bounds before creating a graphics context', async () => {
  const { gltf, close } = await loadGlb(triangle())
  const mesh = gltf.scene.children[0] as Mesh
  mesh.visible = false
  expect(() => stage(gltf, model)).toThrow(/网格/)
  mesh.visible = true
  for (const size of [0, 1e12, Number.NaN]) {
    mesh.scale.setScalar(size)
    expect(() => stage(gltf, model)).toThrow(/尺寸异常/)
  }
  resources(gltf).dispose()
  close()
})

it('projects a named live model node through zoom and rejects a clipped or missing anchor', async () => {
  const { gltf, close } = await loadGlb(triangle())
  const mesh = gltf.scene.children[0] as Mesh
  mesh.name = 'beak'
  const subject = stage(gltf, model)
  subject.update('idle', { packId: 'test', view: { yaw: 0, zoom: .4, x: 0, y: 0 } })
  const first = subject.project('beak')!
  expect(subject.project('unknown')).toBeUndefined()
  subject.update('idle', { packId: 'test', view: { yaw: 0, zoom: .8, x: .1, y: 0 } })
  expect(subject.project('beak')!.x - .55).toBeCloseTo(2 * (first.x - .5))
  mesh.position.x = 1000
  expect(subject.project('beak')).toBeUndefined()
  subject.dispose()
  resources(gltf).dispose()
  close()
})
