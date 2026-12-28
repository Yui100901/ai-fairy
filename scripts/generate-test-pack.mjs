// Deterministic, synthetic 12-frame sheet for A20. No artist assets required.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'

const project = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'))
const parent = realpathSync(process.argv[2] ?? tmpdir())
const rel = relative(project, parent)
if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') throw Error('请选择仓库外的临时目录')
const folder = mkdtempSync(join(parent, 'fairy-12fps-'))
const width = 1024, height = 768, stride = 1 + width * 4
const rows = Buffer.alloc(height * stride)
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const frame = (y >> 8) * 4 + (x >> 8)
    const dx = (x % 256) - 128, dy = (y % 256) - 128 - Math.round(18 * Math.sin(frame * Math.PI / 6))
    if (dx * dx + dy * dy < 96 ** 2) rows.writeUInt32BE(0x43bda1ff, y * stride + 1 + 4 * x)
  }
}
function uint(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
function chunk(name, payload) {
  const data = Buffer.concat([Buffer.from(name), payload])
  return Buffer.concat([uint(payload.length), data, uint(crc32(data))])
}
writeFileSync(join(folder, 'sheet.png'), Buffer.concat([
  Buffer.from([137,80,78,71,13,10,26,10]),
  chunk('IHDR', Buffer.concat([uint(width), uint(height), Buffer.from([8,6,0,0,0])])),
  chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
]))
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
  name: 'AI Fairy 12 fps', idleAnimationId: 'rest',
  animations: [{ id: 'rest', sources: { webp: 'sheet.png' }, spritesheet: {
    frameWidth: 256, frameHeight: 256, rows: 3, columns: 4, frameCount: 12, fps: 12,
  } }],
}))
console.log(folder)
