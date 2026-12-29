import { Box3, Mesh, Vector3 } from 'three'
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
    subject.update('touched', { packId: 'test', view: { yaw, zoom: 0.5, x: 0.2, y: -0.4 } })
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
