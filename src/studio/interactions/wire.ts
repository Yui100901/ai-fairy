// Public, generated resources only. A raster job holds its source File locally
// and runs only when the previous entry has been acknowledged in full.
export type Bytes = Uint8Array<ArrayBuffer>
export type Resource = Bytes | Blob
export type Files = Map<string, Bytes | (() => Promise<Resource>)>
const encoder = new TextEncoder()
export const utf8 = (text: string) => encoder.encode(text)
export const block = 256 * 1024
export const header = 48
const MiB = 1024 * 1024
const documents = {
  readme: 'README.md', manifest: 'manifest.json', appearance: 'appearance.json',
  bindings: 'bindings.json', checklist: 'guide/checklist.json',
}
type Entry = { kind: keyof typeof documents } | { kind: 'art' | 'diagram'; key: string }
export interface Plan { version: 1; entries: Entry[] }

function name(entry: Entry) {
  if ('key' in entry) {
    if (!['art', 'diagram'].includes(entry.kind) || !/^[a-z][a-z0-9-]{0,63}$/.test(entry.key) ||
      /^(?:con|aux|prn|nul|com\d|lpt\d)$/.test(entry.key)) throw Error('无效的图片编号')
    return (entry.kind === 'art' ? 'art/' : 'guide/') + entry.key + '.png'
  }
  if (!Object.hasOwn(documents, entry.kind)) throw Error('无效的作品文档')
  return documents[entry.kind]
}

export function validate(plan: Plan) {
  if (plan.version !== 1 || !(plan.entries.length >= 3 && plan.entries.length <= 1024)) throw Error('作品清单版本或数量无效')
  const names = plan.entries.map(name)
  if (names.some((n, i) => i && names[i - 1]! >= n) ||
    !['manifest.json', 'appearance.json', 'art/idle.png'].every(n => names.includes(n))) throw Error('作品清单重复或缺少必需项')
  return names
}

export function describe(files: Files): Plan {
  const entries = [...files.keys()].sort().map((path): Entry => {
    for (const [key, value] of Object.entries(documents)) if (path === value) return { kind: key as keyof typeof documents }
    const match = /^(art|guide)\/([a-z0-9-]+)\.png$/.exec(path)
    if (!match) throw Error('无效的包内文件名')
    return { kind: match[1] === 'art' ? 'art' : 'diagram', key: match[2]! }
  })
  return { version: 1, entries }
}

export class Limits {
  local = 0
  central = 0
  add(path: string, size: number) {
    if (!Number.isInteger(size) || size <= 0 || size > (path.endsWith('.png') ? 32 : 1) * MiB)
      throw Error(path + ' · 图片须在 32 MiB 内，文档须在 1 MiB 内')
    this.local += 30 + path.length + size
    this.central += 46 + path.length
    if (this.local > 256 * MiB || this.central > MiB || this.local + this.central + 22 > 257 * MiB)
      throw Error('作品超过导出上限，请减少图片或缩小尺寸。')
  }
}

export type Progress = (done: number, total: number) => void

export async function transfer(files: Files, names: string[], id: string, send: (packet: ArrayBuffer) => Promise<void>,
  signal: AbortSignal, progress?: Progress) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error('导出会话无效')
  const limits = new Limits()
  const prefix = utf8('AFK1' + id)
  for (const [index, path] of names.entries()) {
    signal.throwIfAborted()
    const value = files.get(path)!
    const data = typeof value === 'function' ? await value() : value
    const size = data instanceof Blob ? data.size : data.length
    limits.add(path, size)
    for (let offset = 0; offset < size; offset += block) {
      signal.throwIfAborted()
      const end = Math.min(size, offset + block)
      const chunk = data instanceof Blob ? new Uint8Array(await data.slice(offset, end).arrayBuffer()) : data.subarray(offset, end)
      signal.throwIfAborted()
      const packet = new Uint8Array(header + chunk.length)
      packet.set(prefix)
      const view = new DataView(packet.buffer)
      view.setUint32(36, index, true)
      view.setUint32(40, offset, true)
      view.setUint32(44, size, true)
      packet.set(chunk, header)
      await send(packet.buffer)
      signal.throwIfAborted()
      progress?.(index + end / size, names.length)
    }
  }
}
