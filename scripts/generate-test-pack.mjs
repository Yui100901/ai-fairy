// Deterministic fixtures generated outside the repository. Native v3 by default.
// node scripts/generate-test-pack.mjs [--minimal | --full | --aboutme | --receipt] [directory]
// --lines, --persona and --behavior can be combined independently.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'

const { values, positionals } = parseArgs({
  options: Object.fromEntries(['minimal', 'full', 'fairy', 'aboutme', 'receipt', 'lines', 'persona', 'behavior']
    .map(key => [key, { type: 'boolean' }])),
  allowPositionals: true,
})
const modules = ['lines', 'persona', 'behavior']
if (values.full) for (const key of modules) values[key] = true
if (values.receipt) {
  if (values.minimal || values.full || values.behavior) throw Error('星星签收示例使用专用形象和台词，请单独运行 --receipt')
  values.lines = true
}
if (values.aboutme && (values.minimal || values.fairy || modules.some(key => values[key]))) {
  throw Error('AboutMe 示例不接受原生选项')
}
if (values.full && values.minimal) throw Error('最小与完整示例只能选一个')
if (positionals.length > 1) throw Error('仅支持一个输出目录')
const project = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'))
const parent = realpathSync(positionals[0] ?? tmpdir())
const rel = relative(project, parent)
if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') throw Error('请选择仓库外的临时目录')
const folder = mkdtempSync(join(parent, values.aboutme ? 'fairy-12fps-' : 'fairy-v3-'))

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
if (!values.minimal && !values.receipt) png('sheet.png', 1024, 768, (x, y) => {
  const frame = (y >> 8) * 4 + (x >> 8)
  const dx = (x % 256) - 128, dy = (y % 256) - 128 - Math.round(18 * Math.sin(frame * Math.PI / 6))
  return dx * dx + dy * dy < 96 ** 2 ? 0x43bda1ff : 0
})

function writeJSON(file, data) {
  writeFileSync(join(folder, file), JSON.stringify(data, null, 2) + '\n')
}

if (values.receipt) {
  // The star is part of each body. Its concave edges and clear centre
  // exercise exact alpha hits inside the larger elliptical hotspot.
  function drawing(file, cy) {
    png(file, 256, 256, (x, y) => {
      const dx = x - 220, dy = y - cy
      const r = Math.hypot(dx, dy)
      if (r < 4) return 0
      if (r <= 22 + 8 * Math.cos(5 * Math.atan2(dx, -dy))) return 0xffbd38ff
      if (Math.hypot(x - 173, y - cy) < 25) return 0x348e87ff
      if (Math.hypot(x - 104, y - 135) < 84) {
        if (Math.hypot(Math.abs(x - 104) - 30, y - 119) < 7) return 0x26394fff
        if (Math.abs(x - 104) < 20 && Math.abs(y - 145 + (x - 104) ** 2 / 50) < 2) return 0x26394fff
        return 0x87ddcfff
      }
      return Math.hypot(Math.abs(x - 104) - 57, y - 65) < 30 ? 0x77cec1ff : 0
    })
  }
  drawing('hold.png', 185)
  drawing('offer.png', 125)
  const prop = (id, action, y) => ({
    id, action, base: 'body', shape: 'ellipse', x: 190 / 256, y: (y - 30) / 256,
    width: 60 / 256, height: 60 / 256, priority: 5, accepts: ['prop', 'grip'],
  })
  writeJSON('manifest.json', { format: 'ai-fairy', schemaVersion: 3, name: '星星签收',
    appearance: 'appearance.json', lines: 'lines.json', ...(values.persona && { persona: 'persona.json' }) })
  writeJSON('appearance.json', {
    assets: { hold: { type: 'image', src: 'hold.png' }, offer: { type: 'image', src: 'offer.png' } },
    actions: { idle: ['hold'], playing: ['offer'], happy: ['hold'], touched: ['hold'] },
    hotspots: [prop('star-idle', 'core:idle', 185), prop('star', 'core:playing', 125),
      { id: 'ear', action: 'core:idle', base: 'head', shape: 'ellipse', priority: 4,
        x: 17 / 256, y: 35 / 256, width: 60 / 256, height: 60 / 256, accepts: ['touch', 'grip'] }],
  })
} else if (!values.aboutme) {
  png('portrait.png', 256, 256, (x, y) => {
    const dx = Math.abs(x - 128), dy = y - 128
    if (dx * dx + dy * dy >= 96 ** 2) return 0
    if ((dx - 32) ** 2 + (dy + 12) ** 2 < 8 ** 2) return 0x512d3eff
    if (dx < 20 && Math.abs(dy - 28 + dx ** 2 / 50) < 3) return 0x512d3eff
    if ((dx - 50) ** 2 + (dy - 8) ** 2 < 12 ** 2) return 0xff8d74ff
    return 0xffd479ff
  })
  const manifest = { format: 'ai-fairy', schemaVersion: 3, name: '泡泡', appearance: 'appearance.json' }
  if (values.full) Object.assign(manifest, {
    author: 'AI Fairy', license: 'CC0', description: '可离线测试的混合动作示例',
  })
  for (const key of modules) if (values[key]) manifest[key] = key + '.json'
  writeJSON('manifest.json', manifest)
  writeJSON('appearance.json', values.minimal ? {
    assets: { rest: { type: 'image', src: 'portrait.png' } }, actions: { idle: ['rest'] },
  } : {
    poster: 'portrait.png',
    regions: [
      { id: 'head', x: 0.23, y: 0.2, width: 0.54, height: 0.3 },
      { id: 'body', x: 0.23, y: 0.5, width: 0.54, height: 0.3 },
    ],
    assets: {
      bounce: { type: 'spritesheet', src: 'sheet.png', ...spritesheet },
      portrait: { type: 'image', src: 'portrait.png' },
    },
    actions: { idle: ['bounce', 'portrait'], happy: ['portrait', 'bounce'], touched: ['portrait'] },
  })
} else {
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
    name: 'AI Fairy 12 fps', idleAnimationId: 'rest',
    animations: [{ id: 'rest', sources: { webp: 'sheet.png' }, spritesheet }],
  }))
}
if (values.receipt) {
  const line = (id, scene, stage, text, hotspot) => ({
    id, scene, stage, hotspot, text, priority: 1, weight: 1, cooldown: 0, voice: 'silent',
  })
  writeJSON('lines.json', { name: '星星信使', lines: [
    line('ear', 'head', 'head', '左耳听见你啦。', 'ear'),
    line('lift', 'play', 'lift', '扶好我的星星。'),
    line('bonk', 'land', 'collision', '星星没摔坏吧？'),
    line('wake', 'idle', 'sleep-rise', '新的一天，出发！'),
  ] })
} else if (values.lines) {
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
  writeJSON('lines.json', {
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
  })
}
if (values.persona) writeJSON('persona.json', {
  address: '朋友', relationship: '一起看云的伙伴', personality: '好奇、活泼',
  style: '简短自然', boundaries: '不用命令语气', instructions: '喜欢观察天气',
  examples: '窗外有朵云像棉花糖。',
})
if (values.behavior) writeJSON('behavior.json', {
  events: { head: { action: 'touched', ...(values.lines && { lineIds: ['head-a', 'head-b'] }) } },
})
console.log(folder)
