import { expect, it } from 'vitest'
import { autoView, type ModelInfo } from '../model3d'
import { loadGlb } from './load'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const model: ModelInfo = {
  type: 'glb', assetId: 0, view: autoView, expressions: [], animations: [], clips: {},
}

async function measure(...materials: Array<[string, number, number?]>) {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    animations: [],
    meshes: [{ primitives: materials.map((_, material) => ({ attributes: { POSITION: 0, TEXCOORD_0: 3 }, material })) }],
    materials: materials.map(([alphaMode, alpha, alphaCutoff]) => ({
      alphaMode, alphaCutoff, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, alpha] },
    })),
  }))
  const assets = resources(gltf)
  try {
    const scene = stage(gltf, model)
    scene.dispose()
  } finally {
    assets.dispose()
    close()
  }
}

it('rejects a GLB where every fragment is below its alpha cutoff before allocating WebGL', async () => {
  await expect(measure(['MASK', .25, .5])).rejects.toThrow('不可见')
  await expect(measure(['MASK', .49], ['MASK', .51, .6])).rejects.toThrow('不可见')
})

it('keeps the cutoff inclusive and lets other materials, opacity modes and primitives remain visible', async () => {
  await expect(measure(['MASK', .5, .5])).resolves.toBeUndefined()
  await expect(measure(['MASK', .25, .5], ['MASK', .6, .5])).resolves.toBeUndefined()
  await expect(measure(['OPAQUE', 0])).resolves.toBeUndefined()
  await expect(measure(['BLEND', .25])).resolves.toBeUndefined()
})
