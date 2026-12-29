// Minimal non-symmetric mesh with optional embedded PNG. Construct the GLB
// in memory so the unit tests need neither a repository asset nor a decoder.
export function triangle(image?: Uint8Array, extra: Record<string, unknown> = {}) {
  const values = new Float32Array([
    -1, -1, 0, 1, -1, 0, 0, 1, 0,
    0, 1, 0, 0, 0, .5, 0, 0,
    0, 0, 1, 0, 0, 1,
  ])
  const binary = new Uint8Array(values.byteLength + (image ? 4 * Math.ceil(image.length / 4) : 0))
  binary.set(new Uint8Array(values.buffer))
  if (image) binary.set(image, values.byteLength)
  const json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'triangle' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 3 }, material: image ? 0 : undefined }] }],
    buffers: [{ byteLength: binary.byteLength }],
    bufferViews: [
      { buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 },
      { buffer: 0, byteOffset: 44, byteLength: 24 }, { buffer: 0, byteOffset: 68, byteLength: 24 },
      ...image ? [{ buffer: 0, byteOffset: values.byteLength, byteLength: image.length }] : [],
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    animations: [{
      name: 'Move', samplers: [{ input: 1, output: 2 }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
    }],
    ...(image ? {
      images: [{ bufferView: 4, mimeType: 'image/png' }], textures: [{ source: 0 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    } : {}),
    ...extra,
  })
  const metadata = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4))
  const file = new Uint8Array(28 + metadata.length + binary.length)
  new Uint32Array(file.buffer, 0, 5).set([0x46546c67, 2, file.length, metadata.length, 0x4e4f534a])
  file.set(metadata, 20)
  new Uint32Array(file.buffer, 20 + metadata.length, 2).set([binary.length, 0x004e4942])
  file.set(binary, 28 + metadata.length)
  return file.buffer
}
