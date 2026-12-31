// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, onTestFinished } from 'vitest'
import { chunk, words } from './support/pack-fixtures'

const soft = ['--planted', 'land-soft'], hard = ['--planted', 'land-hard']
const ground = (atMs: number) => ({ id: 'ground', x: .05, y: .875, atMs })
const sheet = {
  type: 'spritesheet', src: '图集/落地.png', frameWidth: 32, frameHeight: 8,
  columns: 7, rows: 2, fps: 20, frameCount: 14,
}
const clip = { asset: 'shared', firstFrame: 6, lastFrame: 13, markers: [ground(300)] }

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'fairy-landing-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const json = (name: string, value: unknown) => writeFileSync(join(root, name + '.json'), JSON.stringify(value))
  const bindings = (...choices: unknown[]) => json('cuts', {
    'interaction:land-soft': [{ ...clip, firstFrame: 0, lastFrame: 5, markers: [ground(0)] }],
    'interaction:land-hard': choices,
  })
  const look = (asset: typeof sheet) => json('look', { assets: { shared: asset } })
  mkdirSync(join(root, '图集'))
  const draw = (variant = 'stable') => writeFileSync(join(root, sheet.src), png(variant))
  json('manifest', { format: 'ai-fairy', schemaVersion: 3, appearance: 'look.json', actionBindings: 'cuts.json' })
  look(sheet)
  bindings(clip)
  draw()
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, ['scripts/check-landing.mjs', '--pack', root, ...args], { encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    expect(result.stderr + result.stdout).not.toContain(root)
    const reports = result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    return { status: result.status, error: result.stderr, reports }
  }
  return { run, look, bindings, draw }
}

function png(variant: string) {
  const width = 32 * 7, height = 8 * 2, stride = width * 4
  const pixels = Buffer.alloc(stride * height)
  for (let f = 0; f < 14; f++) {
    const dot = (x: number, y: number, color = 0xff) =>
      pixels.writeUInt32BE(color, (Math.floor(f / 7) * 8 + y) * stride + (f % 7 * 32 + x) * 4)
    // Opaque bounds include two moving upper rows. Marker stays on the left shoe even when it slides.
    dot(6, 0)
    dot(25, 0)
    dot(16, 1 + f % 5)
    const move = (variant === 'slide' && f === 8) || (variant === 'before' && f === 6)
    for (let x = 6; x <= 13; x++) {
      dot(x - (move ? 6 : 0), 7)
      if (variant !== 'one') dot(31 - x + (move ? 6 : 0), 7)
    }
    if (variant === 'color' && f === 8) dot(7, 7, 0xff0000ff)
  }
  // Encode all five filters and split the stream in the middle of the image.
  const rows = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const filter = y % 5, row = y * (stride + 1)
    rows[row] = filter
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const a = x >= 4 ? pixels[i - 4]! : 0, b = y ? pixels[i - stride]! : 0
      const c = x >= 4 && y ? pixels[i - stride - 4]! : 0, p = a + b - c
      const closest = [a, b, c].sort((m, n) => Math.abs(p - m) - Math.abs(p - n))[0]!
      rows[row + 1 + x] = pixels[i]! - [0, a, b, Math.floor((a + b) / 2), closest][filter]!
    }
  }
  const data = deflateSync(rows), split = Math.floor(data.length / 2)
  const result = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([words(width, height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', Buffer.from(data.subarray(0, split))), chunk('IDAT', Buffer.from(data.subarray(split))),
    chunk('IEND'),
  ])
  if (variant === 'corrupt') result[17] = 1
  return result
}

describe('opt-in two-boot landing QA', () => {
  it('checks separate absolute cuts on a shared sheet and permits upper body movement', () => {
    const result = fixture().run(...soft, ...hard)
    expect(result.status).toBe(0)
    expect(result.reports).toMatchObject([
      { ok: true, contact: 0, last: 5, ground: [7, 7] },
      { ok: true, contact: 6, last: 13, ground: [7, 7] },
    ])
    expect(result.reports[1].frames).toHaveLength(8)
  })
  it('detects a six-pixel spread even with a visible marker and identical first and last poses', () => {
    const { draw, run } = fixture()
    draw('slide')
    const result = run(...hard, ...soft)
    expect(result.status).toBe(1)
    const [bad, good] = result.reports
    expect(good.ok).toBe(true)
    expect(bad.frames.at(-1).shoes).toEqual(bad.frames[0].shoes)
    expect(bad.frames[2]).toEqual({ frame: 8, changedPixels: 24, shoes: [[0, 7], [24, 31]] })
  })
  it('reports RGBA differences even with unchanged silhouettes', () => {
    const { draw, run } = fixture()
    draw('color')
    const result = run(...hard)
    expect(result.status).toBe(1)
    expect(result.reports[0].frames[2]).toMatchObject({ changedPixels: 1, shoes: [[6, 13], [18, 25]] })
  })
  it('requires explicit opt-in and a distinct candidate, and skips pre-contact frames', () => {
    const { bindings, draw, run } = fixture()
    expect(run().status).toBe(2)
    expect(run('--planted', 'ledge-walk').status).toBe(2)
    draw('before')
    bindings(clip, { ...clip, markers: [ground(350)] })
    expect(run(...hard).status).toBe(2)
    const result = run(...hard, '--candidate', '1')
    expect(result.status).toBe(0)
    expect(result.reports[0]).toMatchObject({ candidate: 1, contact: 7 })
  })
  it('does not mark malformed, unsupported or unverifiable clips as successes', () => {
    const { bindings, draw, run } = fixture()
    bindings({ ...clip, markers: [ground(250)] })
    expect(run(...hard).error).toContain('帧段')
    bindings({ ...clip, markers: [ground(650)] })
    expect(run(...hard).error).toContain('至少')
    bindings(clip)
    draw('one')
    expect(run(...hard).error).toContain('两段')
    draw('corrupt')
    expect(run(...hard).error).toContain('损坏')
  })
  it('rejects out-of-pack references and oversized declarations before inflate', () => {
    const { look, run } = fixture()
    look({ ...sheet, src: '../other.png' })
    expect(run(...hard).error).toContain('目录内')
    look({ ...sheet, frameWidth: 16_384 })
    expect(run(...hard).error).toContain('上限')
  })
})
