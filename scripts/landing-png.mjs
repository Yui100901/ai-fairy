// Bounded reader for the studio's static, non-interlaced RGBA8 sheets.
// This local QA script has no browser canvas or native pack importer.
import { crc32, inflateSync } from 'node:zlib'

function paeth(a, b, c) {
  const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c)
  if (da <= db && da <= dc) return a
  return db <= dc ? b : c
}

function unfilter(bytes, width, height) {
  const stride = width * 4, expected = (stride + 1) * height
  const { buffer: rows, engine } = inflateSync(bytes, { maxOutputLength: expected, info: true })
  if (rows.length !== expected || engine.bytesWritten !== bytes.length) throw Error('PNG 扫描行长度异常')
  // Strip each filter byte in place. A decoded pixel never overlaps unread input.
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1), filter = rows[row]
    if (filter > 4) throw Error('PNG 过滤器无效')
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const a = x >= 4 ? rows[i - 4] : 0
      const b = y ? rows[i - stride] : 0
      const c = y && x >= 4 ? rows[i - stride - 4] : 0
      const p = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b
        : filter === 3 ? (a + b) >> 1 : paeth(a, b, c)
      rows[i] = rows[row + x + 1] + p
    }
  }
  return rows.subarray(0, stride * height)
}

export function sheetPixels(png, width, height) {
  if (width > 16_384 || height > 16_384 || width * height > 16 * 1024 * 1024) {
    throw Error('图集超过离线检查上限')
  }
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw Error('本工具只检查 PNG 图集')
  }
  const parts = []
  let ended = false
  for (let pos = 8, chunks = 0; pos + 12 <= png.length && chunks++ < 4096;) {
    const length = png.readUInt32BE(pos), end = pos + 8 + length
    const kind = png.toString('latin1', pos + 4, pos + 8)
    if (end + 4 > png.length || crc32(png.subarray(pos + 4, end)) !== png.readUInt32BE(end)) {
      throw Error('PNG 数据块损坏')
    }
    const data = png.subarray(pos + 8, end)
    if (pos === 8) {
      if (kind !== 'IHDR' || length !== 13 || data.readUInt32BE(0) !== width || data.readUInt32BE(4) !== height) {
        throw Error('PNG 尺寸与声明的帧表不一致')
      }
      if (!data.subarray(8).equals(Buffer.from([8, 6, 0, 0, 0]))) throw Error('仅支持非交错 RGBA8 图集')
    } else if (kind === 'IDAT' && !ended) {
      parts.push(data)
    } else if (kind === 'IEND' && !length && parts.length && end + 4 === png.length) {
      return unfilter(Buffer.concat(parts), width, height)
    } else {
      if (!/^[a-z][a-zA-Z]{3}$/.test(kind) || ['acTL', 'fcTL', 'fdAT'].includes(kind)) {
        throw Error('不支持此 PNG 图集结构')
      }
      if (parts.length) ended = true
    }
    pos = end + 4
  }
  throw Error('PNG 数据不完整或分块过多')
}
