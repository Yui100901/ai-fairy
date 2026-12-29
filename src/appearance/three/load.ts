import { LoadingManager, Texture } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

// The native import gate has already inspected the binary. Never let a loader
// turn even an unexpected reference into a URL or a filesystem request.
export async function loadGlb(bytes: ArrayBuffer, signal?: AbortSignal) {
  const blocked = () => { throw new Error('模型必须自包含，不能引用外部资源。') }
  const manager = new LoadingManager().setURLModifier(blocked)
  const loader = new GLTFLoader(manager)
  const images = new Set<ImageBitmap>()
  let closed = false
  let imageError = false
  function close() {
    closed = true
    images.forEach(bitmap => bitmap.close())
    images.clear()
  }
  function check() {
    if (signal?.aborted || closed) throw new DOMException('模型加载已取消', 'AbortError')
  }

  loader.register(parser => {
    const { json } = parser
    if (json.extensions?.VRM || json.extensions?.VRMC_vrm) throw new Error('请按 VRM 形象导入。')
    if ([...json.buffers ?? [], ...json.images ?? []].some(entry => 'uri' in entry)) blocked()
    // GLTFLoader's default ImageBitmapLoader fetches temporary blob URLs.
    // Decode only inspected buffer views in memory, retaining normal samplers.
    const decoded = new Map<number, Promise<ImageBitmap>>()
    async function read(index: number) {
      const { bufferView, mimeType } = json.images[index]
      if (!Number.isInteger(bufferView) || !['image/png', 'image/jpeg'].includes(mimeType)) blocked()
      const buffer = await parser.getDependency('bufferView', bufferView)
      check()
      const bitmap = await createImageBitmap(new Blob([buffer], { type: mimeType }),
        { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
      if (closed || signal?.aborted) bitmap.close()
      check()
      images.add(bitmap)
      return bitmap
    }
    parser.loadImageSource = async index => {
      if (!decoded.has(index)) decoded.set(index, read(index))
      try {
        const texture = new Texture(await decoded.get(index)!)
        texture.needsUpdate = true
        return texture
      } catch (error) {
        // GLTFLoader tolerates broken textures. Do not silently lose opacity.
        imageError = true
        throw error
      }
    }
    return { name: 'FairyLocalImages' }
  })
  try {
    check()
    const gltf = await loader.parseAsync(bytes, '')
    check()
    if (imageError) throw new Error('模型内嵌贴图解码失败。')
    return { gltf, close }
  } catch (error) {
    close()
    throw error
  }
}
