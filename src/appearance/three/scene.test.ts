import { afterEach, expect, it, vi } from 'vitest'
import { Mesh } from 'three'
import { autoView, type ModelInfo } from '../model3d'
import { loadGlb } from './load'
import { openScene } from './index'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const info: ModelInfo = {
  type: 'glb', assetId: 0, view: autoView, expressions: [],
  animations: [{ name: 'Move', duration: 1 }], clips: { touched: 0 },
}
afterEach(() => vi.unstubAllGlobals())

it('uses actual GLB geometry and clip time, and keeps instance, pose and framing independent', async () => {
  const bytes = triangle()
  const a = await loadGlb(bytes)
  const b = await loadGlb(bytes)
  expect(a.gltf.animations[0]?.duration).toBe(1)
  const first = stage(a.gltf, info)
  const other = stage(b.gltf, info)
  const node = a.gltf.scene.children[0]!
  const view = { ...autoView, yaw: 40, x: .3, zoom: 1.5 }
  first.update('touched')
  other.update('idle')
  expect(other.animated).toBe(false)
  expect(first.animated).toBe(true)
  first.advance(.5)
  expect(node.position.x).toBeCloseTo(.25)
  first.update('touched', { packId: 'a', view })
  expect(node.position.x).toBeCloseTo(.25)
  expect(b.gltf.scene.children[0]!.position.x).toBe(0)
  first.advance(.1)
  expect(node.position.x).toBeCloseTo(.3)
  first.update('touched', undefined, true)
  first.advance(.5)
  expect(first.animated).toBe(false)
  expect(node.position.x).toBe(0)
  first.update('idle', { packId: 'a', clips: { idle: 0 } })
  first.advance(.5)
  expect(node.position.x).toBeCloseTo(.25)
  first.update('sleep')
  expect(first.animated).toBe(false)
  expect(node.position.x).toBe(0)
  first.dispose()
  other.dispose()
  for (const file of [a, b]) { resources(file.gltf).dispose(); file.close() }
})

it('rejects external references, VRM masquerading as GLB and invisible input without fetching', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  for (const extra of [{ images: [{ uri: 'remote.png' }] }, { buffers: [{ uri: 'data:fake' }] }]) {
    await expect(loadGlb(triangle(undefined, extra))).rejects.toThrow('自包含')
  }
  await expect(loadGlb(triangle(undefined, { extensions: { VRMC_vrm: {} } }))).rejects.toThrow('VRM')
  const { gltf, close } = await loadGlb(triangle(undefined, { scenes: [{ nodes: [] }], animations: [] }))
  expect(() => stage(gltf, info)).toThrow('没有可显示的网格')
  close()
  expect(fetch).not.toHaveBeenCalled()
})

it('decodes embedded texture views without URLs, counts unique allocations and releases once', async () => {
  const bitmap = { width: 2, height: 2, close: vi.fn() }
  const createImageBitmap = vi.fn(async () => bitmap)
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  const { gltf, close } = await loadGlb(triangle(new Uint8Array(4)))
  const mesh = gltf.scene.children[0] as Mesh
  gltf.scene.add(mesh.clone())
  const disposed = vi.spyOn(mesh.geometry, 'dispose')
  const assets = resources(gltf)
  expect(createImageBitmap).toHaveBeenCalledOnce()
  expect(assets).toMatchObject({ textures: 1, geometries: 1, estimatedBytes: 76 })
  assets.dispose()
  assets.dispose()
  close()
  close()
  expect(disposed).toHaveBeenCalledOnce()
  expect(bitmap.close).toHaveBeenCalledOnce()
})

it('reclaims a decoded bitmap after cancellation and never allocates a late WebGL canvas', async () => {
  const controller = new AbortController()
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', async () => { controller.abort(); return { close } })
  const createElement = vi.fn()
  vi.stubGlobal('document', { createElement })
  await expect(openScene(triangle(new Uint8Array(4)), info, vi.fn(), controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(close).toHaveBeenCalledOnce()
  expect(createElement).not.toHaveBeenCalled()
})

it('reports missing WebGL 2 without touching a 2D context', async () => {
  const getContext = vi.fn(() => null)
  vi.stubGlobal('document', { createElement: () => ({ getContext, removeEventListener: vi.fn() }) })
  await expect(openScene(triangle(), info, vi.fn())).rejects.toThrow('WebGL 2')
  expect(getContext).toHaveBeenCalledOnce()
  expect(getContext.mock.calls[0]).toContain('webgl2')
})
