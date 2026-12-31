// Opt-in art QA only. Never apply a two-boot constraint to general imports.
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { sheetPixels } from './landing-png.mjs'

const usage = 'node scripts/check-landing.mjs --pack <v3 角色目录> --planted land-soft [--planted land-hard] [--candidate 0]'
const threshold = 24 // src/appearance/frame.ts hitThreshold

function check(ok, message) {
  if (!ok) throw Error(message)
}

function read(root, name, extension) {
  check(typeof name === 'string' && name.toLowerCase().endsWith(extension), '缺少文件路径或文件类型不支持')
  let file = root
  for (const part of name.split('/')) {
    check(part && !/[\\:\0]/.test(part) && !/[. ]$/.test(part), '文件必须位于角色目录内')
    file = join(file, part)
    check(!lstatSync(file).isSymbolicLink(), '不读取链接')
  }
  const stat = lstatSync(file)
  const limit = (extension === '.png' ? 32 : 1) * 1024 * 1024
  check(stat.isFile() && stat.size <= limit, '文件过大或不是普通文件')
  return readFileSync(file)
}

function sample(root, asset, cut) {
  check(asset?.type === 'spritesheet', '仅支持二维精灵图候选')
  const { frameWidth: w, frameHeight: h, columns, rows, frameCount, fps } = asset
  const { firstFrame: first = 0, lastFrame: last = frameCount - 1, markers } = cut
  const width = w * columns, height = h * rows
  check([w, h, columns, rows, frameCount].every(v => Number.isSafeInteger(v) && v > 0)
    && frameCount <= Math.min(4096, columns * rows) && Number.isFinite(fps) && fps >= 1 && fps <= 60, '图集参数无效')
  check(Number.isInteger(first) && Number.isInteger(last) && first >= 0 && first <= last && last < frameCount, '帧段越界')
  const ground = Array.isArray(markers) ? markers.filter(m => m?.id === 'ground') : []
  check(ground.length === 1, '需要一个 ground 接点')
  const [{ atMs, x: u, y: v }] = ground
  check(Number.isSafeInteger(atMs) && [u, v].every(n => Number.isFinite(n) && n >= 0 && n <= 1), 'ground 接点缺少有效的时间或坐标')
  // Marker time is absolute even when two takes share one sheet.
  const contact = Math.floor(atMs * fps / 1000 + 1e-8)
  check(contact >= first && contact <= last, 'ground 接点不在指定帧段内')
  check(contact < last, '触地后至少还需要一帧')
  const bytes = sheetPixels(read(root, asset.src, '.png'), width, height)
  const pixel = (f, x, y) => ((Math.floor(f / columns) * h + y) * width + f % columns * w + x) * 4
  const visible = (f, x, y) => bytes[pixel(f, x, y) + 3] >= threshold

  // Authored coordinates are relative to the visible bounds of the contact
  // frame. Measure every later frame at the same absolute canvas position.
  let left = w, right = -1, top = h, bottom = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!visible(contact, x, y)) continue
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = y
  }
  check(right >= left, '触地帧为空')
  const gx = Math.min(right, left + Math.round((right + 1 - left) * u))
  const gy = Math.min(bottom, top + Math.round((bottom + 1 - top) * v))
  check(visible(contact, gx, gy), 'ground 接点落在透明区')

  const frames = []
  for (let frame = contact; frame <= last; frame++) {
    const shoes = []
    let start, changedPixels = 0
    for (let x = 0; x <= w; x++) {
      if (x < w && visible(frame, x, gy)) start ??= x
      else if (start !== undefined) {
        shoes.push([start, x - 1])
        start = undefined
      }
    }
    if (frame === contact) check(shoes.length === 2, '触地扫描线需要两段独立鞋底，本工具不适用于该姿势')
    for (let y = gy; y < h; y++) for (let x = 0; x < w; x++) {
      if (bytes.readUInt32BE(pixel(frame, x, y)) !== bytes.readUInt32BE(pixel(contact, x, y))) changedPixels++
    }
    frames.push({ frame, shoes, changedPixels })
  }
  return { first, last, fps, contact, ground: [gx, gy], frames, ok: frames.every(f => !f.changedPixels) }
}

function main() {
  const { values } = parseArgs({ options: {
    pack: { type: 'string' }, planted: { type: 'string', multiple: true },
    candidate: { type: 'string' }, help: { type: 'boolean' },
  } })
  if (values.help) return console.log(usage)
  const { pack, planted = [], candidate } = values
  check(pack && planted.length && planted.length === new Set(planted).size
    && planted.every(key => ['land-soft', 'land-hard'].includes(key)), usage)
  check(candidate === undefined || /^(?:[0-9]|1[0-5])$/.test(candidate), '候选序号应在 0–15 之间')
  const root = realpathSync(pack)
  const json = name => JSON.parse(read(root, name, '.json').toString('utf8').replace(/^\uFEFF/, ''))
  const manifest = json('manifest.json')
  check(manifest?.format === 'ai-fairy' && manifest.schemaVersion === 3, '需要 AI Fairy v3 角色目录')
  const { assets } = json(manifest.appearance)
  const bindings = json(manifest.actionBindings)
  for (const key of planted) {
    const action = 'interaction:' + key, choices = bindings[action], index = Number(candidate ?? 0)
    check(Array.isArray(choices) && choices[index], action + ' 没有指定的候选')
    check(choices.length === 1 || candidate !== undefined, action + ' 有多个候选，请明确 --candidate 序号')
    const cut = choices[index]
    const result = sample(root, assets[cut.asset], cut)
    console.log(JSON.stringify({ action, candidate: index, ...result }))
    if (!result.ok) process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  // The CLI can be used in issue triage. Keep paths and malformed private JSON out of diagnostics.
  if (error instanceof SyntaxError) console.error('角色目录中的 JSON 无效')
  else if (error.path) console.error('角色文件无法读取', error.code)
  else console.error(error.message)
  process.exitCode = 2
}
