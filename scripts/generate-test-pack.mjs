// Deterministic fixtures generated outside the repository. Default: A20 AboutMe.
// node scripts/generate-test-pack.mjs [--fairy [--lines]] [existing-output-directory]
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'

const { values, positionals } = parseArgs({
  options: { fairy: { type: 'boolean' }, lines: { type: 'boolean' } }, allowPositionals: true,
})
if (values.lines && !values.fairy) throw Error('台词示例需要同时指定 --fairy')
if (positionals.length > 1) throw Error('仅支持一个输出目录')
const project = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'))
const parent = realpathSync(positionals[0] ?? tmpdir())
const rel = relative(project, parent)
if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') throw Error('请选择仓库外的临时目录')
const folder = mkdtempSync(join(parent, values.fairy ? 'fairy-mixed-' : 'fairy-12fps-'))

function uint(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
function chunk(name, payload) {
  const data = Buffer.concat([Buffer.from(name), payload])
  return Buffer.concat([uint(payload.length), data, uint(crc32(data))])
}
function png(file, width, height, pixel) {
  const stride = 1 + width * 4
  const rows = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rows.writeUInt32BE(pixel(x, y), y * stride + 1 + 4 * x)
    }
  }
  writeFileSync(join(folder, file), Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([uint(width), uint(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]))
}

const spritesheet = { frameWidth: 256, frameHeight: 256, rows: 3, columns: 4, frameCount: 12, fps: 12 }
png('sheet.png', 1024, 768, (x, y) => {
  const frame = (y >> 8) * 4 + (x >> 8)
  const dx = (x % 256) - 128, dy = (y % 256) - 128 - Math.round(18 * Math.sin(frame * Math.PI / 6))
  return dx * dx + dy * dy < 96 ** 2 ? 0x43bda1ff : 0
})

if (values.fairy) {
  png('portrait.png', 256, 256, (x, y) => {
    const dx = Math.abs(x - 128), dy = y - 128
    if (dx * dx + dy * dy >= 96 ** 2) return 0
    if ((dx - 32) ** 2 + (dy + 12) ** 2 < 8 ** 2) return 0x512d3eff
    if (dx < 20 && Math.abs(dy - 28 + dx ** 2 / 50) < 3) return 0x512d3eff
    if ((dx - 50) ** 2 + (dy - 8) ** 2 < 12 ** 2) return 0xff8d74ff
    return 0xffd479ff
  })
  writeFileSync(join(folder, 'fairy.json'), JSON.stringify({
    schemaVersion: 1, name: 'AI Fairy 混合动作示例', poster: 'portrait.png',
    regions: [
      { id: 'head', x: 0.23, y: 0.2, width: 0.54, height: 0.3 },
      { id: 'body', x: 0.23, y: 0.5, width: 0.54, height: 0.3 },
    ],
    assets: {
      bounce: { type: 'spritesheet', src: 'sheet.png', ...spritesheet },
      portrait: { type: 'image', src: 'portrait.png' },
    },
    actions: { idle: ['bounce', 'portrait'], happy: ['portrait', 'bounce'], touched: ['portrait'] },
  }, null, 2))
} else {
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
    name: 'AI Fairy 12 fps', idleAnimationId: 'rest',
    animations: [{ id: 'rest', sources: { webp: 'sheet.png' }, spritesheet }],
  }))
}
if (values.lines) {
  // Short, silent PCM fixture for testing file handling without a provider.
  const wav = Buffer.alloc(44 + 3200)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  writeFileSync(join(folder, 'sample.wav'), wav)
  const line = (id, scene, text, extra = {}) => ({
    id, scene, text, priority: 10, weight: 1, cooldown: 0, voice: 'silent', ...extra,
  })
  writeFileSync(join(folder, 'fairy.lines.json'), JSON.stringify({
    schemaVersion: 1,
    name: '泡泡的问候',
    lines: [
      line('hello', 'summon', '我来啦，今天一起做什么？', { action: 'happy', voice: 'audio', audio: 'sample.wav' }),
      line('head-a', 'head', '再摸一下！', { priority: 20, cooldown: 15, action: 'touched' }),
      line('head-b', 'head', '好舒服呀。', { weight: 3 }),
      line('head-c', 'head', '轮到我夸夸你了。'),
      line('rest', 'idle', '窗外的云很像棉花糖。', { cooldown: 180 }),
      line('game', 'play', '我接住了！'),
      line('home', 'land', '安全落地！'),
    ],
  }, null, 2))
}
console.log(folder)
