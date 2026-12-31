import { invoke } from '@tauri-apps/api/core'

type Payload = ArrayBuffer | Readonly<ArrayBufferView<ArrayBuffer>>
const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const header = 12
const perFrame = 1024 * 1024

// The host validates dimensions and ownership. This boundary checks framing
// before invoking the decoder, including a view's offset into a larger buffer.
export function pngBytes(payload: Payload, expected?: number) {
  const data = ArrayBuffer.isView(payload)
    ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    : payload instanceof ArrayBuffer ? new Uint8Array(payload) : undefined
  if (!data || !(data.buffer instanceof ArrayBuffer)) throw Error('图片响应类型无效')
  if (expected !== undefined) {
    if (!Number.isInteger(expected) || expected < 1 || expected > 6 || data.length <= header) throw Error('分片长度无效')
    const view = new DataView(data.buffer, data.byteOffset, header)
    if (view.getUint32(0) !== 0x41465350 || view.getUint16(4, true) !== 1 ||
      view.getUint16(6, true) !== expected || view.getUint32(8, true) !== data.length - header) {
      throw Error('分片帧数或协议不符')
    }
  }
  const png = expected === undefined ? data : data.subarray(header)
  if (png.length <= signature.length || png.length > (expected ?? 1) * perFrame ||
    !signature.every((v, i) => v === png[i])) throw Error('图片数据无效')
  return png
}

interface Pending { response: Promise<Payload>; consumers: (() => boolean)[] }
// A module instance belongs to one authorized WebView. Only coalesce pending
// requests while a consumer is still current. A replacement cannot adopt a
// cancelled read. No retained bytes, and each decoder owns its own bitmap.
const pending = new Map<string, Pending>()

export async function readPng(packId: string, assetId: number | null, catalogRevision: number | undefined,
  current: () => boolean, strip?: { index: number; frames: number }) {
  if (!current()) return
  const key = JSON.stringify([packId, catalogRevision, assetId, strip?.index])
  let entry = pending.get(key)
  if (!entry?.consumers.some(active => active())) {
    const response = strip
      ? invoke<Payload>('read_pack_strip', { packId, assetId, catalogRevision, index: strip.index })
      : invoke<Payload>('read_pack_still', { packId, assetId, catalogRevision })
    entry = { response, consumers: [] }
    pending.set(key, entry)
  }
  entry.consumers.push(current)
  let data: Payload
  try { data = await entry.response }
  finally { if (pending.get(key) === entry) pending.delete(key) }
  if (!current()) return
  const png = pngBytes(data, strip?.frames)
  const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
  if (current()) return bitmap
  bitmap.close()
}
