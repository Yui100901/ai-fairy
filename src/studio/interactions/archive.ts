import { invoke, isTauri } from '@tauri-apps/api/core'

// A small ZIP32 writer for generated UTF-8 documents and already compressed
// artwork. Use stored entries so extraction needs no extra codec or server.
export type Bytes = Uint8Array<ArrayBuffer>
export type Files = Map<string, Bytes>

const encoder = new TextEncoder()
export const utf8 = (text: string): Bytes => encoder.encode(text)

const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function checksum(bytes: Bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = table[(crc ^ byte) & 255]! ^ (crc >>> 8)
  return ~crc >>> 0
}

// All paths are assigned by the generator. Never encode user file names.
export function archive(files: Files): Blob {
  const bodies: Bytes[] = []
  const directory: Bytes[] = []
  let offset = 0
  let size = 0
  for (const [path, bytes] of files) {
    if (!/^(?:[\w-]+\/)*[\w-]+\.[\w-]+$/.test(path) || path.length > 1024) throw Error('无效的包内文件名')
    const name = utf8(path)
    const crc = checksum(bytes)
    const header = (central: boolean) => {
      const n = central ? 6 : 4
      const block = new Uint8Array((central ? 46 : 30) + name.length)
      const view = new DataView(block.buffer)
      view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true)
      if (central) {
        view.setUint16(4, 20, true)
        view.setUint32(42, offset, true)
      }
      view.setUint16(n, 20, true)
      view.setUint16(n + 2, 0x800, true)
      view.setUint16(n + 8, 0x21, true) // 1980-01-01
      view.setUint32(n + 10, crc, true)
      view.setUint32(n + 14, bytes.length, true)
      view.setUint32(n + 18, bytes.length, true)
      view.setUint16(n + 22, name.length, true)
      block.set(name, block.length - name.length)
      return block
    }
    const local = header(false)
    const index = header(true)
    directory.push(index)
    bodies.push(local, bytes)
    offset += local.length + bytes.length
    size += index.length
    if (offset > 256 * 1024 * 1024 || directory.length > 1024) throw Error('作品超过导出上限，请减少图片或缩小尺寸。')
  }
  const end = new Uint8Array(22)
  const tail = new DataView(end.buffer)
  tail.setUint32(0, 0x06054b50, true)
  tail.setUint16(8, directory.length, true)
  tail.setUint16(10, directory.length, true)
  tail.setUint32(12, size, true)
  tail.setUint32(16, offset, true)
  return new Blob([...bodies, ...directory, end], { type: 'application/zip' })
}

export async function download(files: Files, name: string): Promise<'saved' | 'cancelled' | 'requested'> {
  const zip = archive(files)
  if (isTauri()) {
    const saved = await invoke<boolean>('export_interaction_kit', new Uint8Array(await zip.arrayBuffer()))
    return saved ? 'saved' : 'cancelled'
  }
  const a = document.createElement('a')
  const url = URL.createObjectURL(zip)
  a.href = url
  a.download = name
  document.body.append(a)
  try { a.click(); return 'requested' } finally {
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
