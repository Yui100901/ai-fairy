import { crc32 } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { interactionAtoms } from '../../appearance/interactions'
import { describe, validate, transfer, utf8, type Files } from './wire'
import { Zip } from './zip'
import { included, issue, match, mirror, pack, slots, type Art, type Artwork, type Group } from './kit'
import { starter } from './example'
import fixture from './fixture.json'
import example from './example.fixture.json'

// Native tests generate PNGs for the exact same metadata. Here the raster
// function returns opaque test bytes so the archive checks do not need a GPU.
vi.mock('./paint', () => ({
  exampleImage: async (key: string) => new TextEncoder().encode('pixels-' + key),
  diagram: async () => new Uint8Array([1, 3, 5]),
}))
async function archive(files: Files) {
  const plan = describe(files)
  const zip = new Zip(plan)
  await transfer(files, validate(plan), '0'.repeat(32), async data => zip.write(data), new AbortController().signal)
  return zip.finish()
}
const text = (files: Files, path: string) => new TextDecoder().decode(files.get(path) as Uint8Array)
const parse = (files: Files, path: string) => JSON.parse(text(files, path))
const credit = { name: '落地测试', author: 'AI Fairy', license: 'CC0' }
const groups: Group[] = ['edge', 'flight', 'ledge', 'hold', 'mood', 'nap', 'duet']
function picture(width = 2, height = 2) {
  return { file: new File(['private photo metadata'], 'private-name.webp'), width, height }
}
const idle = () => ({ picture: picture() })
const render = async () => new Uint8Array([1, 2, 3])

it('shares a native import fixture, reuses a sheet for two cuts and stores absolute millisecond contacts', async () => {
  const sheet = picture(14, 4)
  const cut = (first: number, last: number) => ({
    picture: sheet, grid: { columns: 7, rows: 2, fps: 20, first, last, mark: { id: 'ground', frame: first, x: .5, y: .9 } },
  })
  const files = await pack(credit, groups, {
    'core:idle': idle(), 'interaction:edge-peek-left': idle(),
    'interaction:land-soft': cut(0, 5), 'interaction:land-hard': cut(6, 13),
  }, render)
  expect(files.size).toBe(6)
  for (const [path, obj] of Object.entries(fixture)) expect(parse(files, path)).toEqual(obj)
  expect(await (await archive(files)).text()).not.toContain('private')
})

it('writes one image without bindings and skips unselected groups even when their drafts are invalid', async () => {
  const art: Artwork = { 'core:idle': idle(), 'interaction:airborne': {
    ...idle(), grid: { first: 1, last: 0, columns: 1, rows: 1, fps: 1 },
  } }
  const files = await pack(credit, ['edge'], art, render)
  expect(parse(files, 'manifest.json')).not.toHaveProperty('actionBindings')
  expect(files.size).toBe(3)
  await expect(pack(credit, ['flight'], art, render)).rejects.toThrow('airborne')
  await expect(pack(credit, [], {}, render)).rejects.toThrow('待机图')
  await expect(pack({ ...credit, name: 'https://example.org' }, [], art, render)).rejects.toThrow('name')
})

it('exports only the enabled hotspot-to-part mapping and keeps mirrored identities and private draft data separate', async () => {
  const left = slots.find(s => s.key === 'edge-peek-left')!
  const right = slots.find(s => s.key === 'edge-peek-right')!
  const source: Art = {
    ...idle(),
    hotspots: [{ id: 'pin', action: left.id, x: .2, y: .1, width: .3, height: .2, shape: 'ellipse',
      priority: 0, base: 'head', accepts: ['touch'] }],
    zoneNotes: [{ source: 'manual', locked: true, partId: 'earring' }],
  }
  const flipped = mirror(source, right, ['pin', 'pin-right'])
  const project = { 'core:idle': idle(), [left.id]: source, [right.id]: flipped }
  const files = await pack(credit, ['edge'], project, render)
  const look = parse(files, 'appearance.json')
  expect(look.hotspots[1]).toMatchObject({ x: .5, id: 'pin-right-2', action: right.id })
  expect(look.interactions).toEqual({ zones: { pin: 'earring', 'pin-right-2': 'earring' } })
  expect(text(files, 'appearance.json')).not.toMatch(/source|locked|zoneNotes|manual|partId/)
  expect(parse(await pack(credit, [], project, render), 'appearance.json')).not.toHaveProperty('interactions')
  expect(parse(await pack(credit, ['edge'], { 'core:idle': idle(), [left.id]: { ...source, zoneNotes: undefined } }, render),
    'appearance.json')).not.toHaveProperty('interactions')
  source.zoneNotes![0]!.partId = 'bad id'
  await expect(pack(credit, ['edge'], project, render)).rejects.toThrow('部位编号')
})

it('uses the runtime catalog for every base and direction, with explicit per-image mirroring only', async () => {
  expect(slots.filter(s => s.id.startsWith('interaction:')).map(s => s.id)).toEqual(interactionAtoms.map(a => a.id))
  const art: Artwork = { 'core:idle': idle() }
  for (const slot of included(groups)) {
    const target = match(new File([], slot.key + '.PNG'))
    expect(target?.id).toBe(slot.id)
    art[slot.id] = idle()
  }
  expect(match(new File([], 'unknown.png'))).toBeUndefined()
  const files = await pack(credit, groups, art, render)
  const bindings = parse(files, 'bindings.json')
  expect(Object.keys(bindings)).toHaveLength(slots.length - 1)
  expect(parse(files, 'appearance.json').actions['duet-wave']).toEqual(['duet-wave'])
  for (const slot of slots.slice(1)) expect(bindings[slot.id]).toEqual([{ asset: slot.key, mode: slot.mode }])
  const left = { ...idle(), grid: { columns: 2, rows: 1, first: 0, last: 1, fps: 10,
    mark: { id: 'hand', frame: 1, x: .25, y: .2 } } }
  const right = mirror(left)
  expect(right.mirror).toBe(true)
  expect(right.grid?.mark).toMatchObject({ x: .75, frame: 1 })
  expect(left.grid.mark.x).toBe(.25)
})

it('pinpoints invalid grid, rate, range and contact before writing a broken reference', () => {
  const slot = slots.find(s => s.key === 'land-soft')!
  const validate = (changes: Partial<NonNullable<Art['grid']>>) => issue(slot, {
    ...idle(), grid: { first: 0, last: 1, columns: 2, rows: 1, fps: 24, ...changes },
  })
  expect(validate({})).toBeUndefined()
  expect(validate({ rows: 3 })).toContain('行列')
  expect(validate({ last: 2 })).toContain('越界')
  expect(validate({ fps: 61 })).toContain('帧率')
  expect(validate({ mark: { id: 'touch', frame: 2, x: .2, y: 0 } })).toContain('接点')
  expect(validate({ mark: { id: '../a', frame: 0, x: .2, y: 0 } })).toContain('接点')
  expect(validate({ mark: { id: 'foot', frame: 1, x: 2, y: 0 } })).toContain('接点')
})

it('exports selected module instructions without author data, plus an independently usable sample', async () => {
  const template = await starter(['flight'], false)
  expect(parse(template, 'guide/checklist.json').map((s: { key: string }) => s.key))
    .toEqual(included(['flight']).map(s => s.key))
  expect(template.has('guide/land-soft.png')).toBe(true)
  expect(template.has('guide/edge-peek.png')).toBe(false)
  expect(text(template, 'README.md')).toContain('脚底触地帧')
  expect(template.has('bindings.json')).toBe(false)
  const sample = await starter([], true)
  expect(parse(sample, 'bindings.json')['interaction:land-hard'][0]).toMatchObject({
    firstFrame: 6, lastFrame: 13, asset: 'land-soft',
  })
  expect(sample.has('art/edge-peek-right.png')).toBe(true)
  expect(sample.has('art/edge-peek-left.png')).toBe(true)
})

it('keeps the actual example in sync with the native manifest import and re-export fixture', async () => {
  const files = await starter([], true)
  for (const [path, expected] of Object.entries(example)) expect(parse(files, path)).toEqual(expected)
  for (const asset of Object.values(example['appearance.json'].assets)) expect(files.has(asset.src)).toBe(true)
})

it('writes standard stored ZIP records with correct CRC, lengths and offsets, never external paths', async () => {
  const files = new Map([['appearance.json', utf8('{}')], ['art/idle.png', new Uint8Array([0, 1, 2, 3])], ['manifest.json', utf8('芽芽')]])
  const bytes = Buffer.from(await (await archive(files)).arrayBuffer())
  const end = bytes.length - 22
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50)
  expect(bytes.readUInt16LE(end + 10)).toBe(files.size)
  let pos = bytes.readUInt32LE(end + 16)
  for (const [path, content] of files) {
    expect(bytes.readUInt32LE(pos)).toBe(0x02014b50)
    const start = bytes.readUInt32LE(pos + 42)
    expect(bytes.readUInt32LE(start)).toBe(0x04034b50)
    expect(bytes.readUInt16LE(start + 8)).toBe(0)
    expect(bytes.readUInt32LE(start + 14)).toBe(crc32(content))
    expect(bytes.readUInt32LE(pos + 16)).toBe(crc32(content))
    const data = start + 30 + bytes.readUInt16LE(start + 26)
    expect(bytes.toString('utf8', start + 30, data)).toBe(path)
    expect(bytes.subarray(data, data + bytes.readUInt32LE(start + 18))).toEqual(Buffer.from(content))
    pos += 46 + bytes.readUInt16LE(pos + 28)
  }
  expect(pos).toBe(end)
  expect(() => describe(new Map([['../bad.png', utf8('bad')]]))).toThrow()
})

it('stores two independent hand anchors within the same frame, with strictly increasing timestamps', async () => {
  const files = await pack(credit, ['ledge'], {
    'core:idle': idle(),
    'interaction:ledge-hang': { ...idle(), grid: {
      columns: 2, rows: 1, fps: 60, first: 1, last: 1,
      mark: { id: 'left-hand', frame: 1, x: .2, y: .15, right: { x: .83, y: .16 } },
    } },
  }, render)
  expect(parse(files, 'bindings.json')['interaction:ledge-hang'][0].markers).toEqual([
    { id: 'left-hand', atMs: 17, x: .2, y: .15 }, { id: 'right-hand', atMs: 18, x: .83, y: .16 },
  ])
})

it('exports only a validated optional head zone and keeps duet handoffs inside the original cut', async () => {
  const head = { x: .17, y: .15, width: .66, height: .56 }
  const sample = await starter([], true)
  const blank = await starter([], false)
  expect(parse(sample, 'appearance.json').regions).toEqual([{ id: 'head', ...head }])
  expect(parse(blank, 'appearance.json')).not.toHaveProperty('regions')
  const art: Artwork = { 'core:idle': idle() }
  for (const invalid of [{ x: -.1 }, { width: 0 }, { height: 1 }, { y: NaN }]) {
    await expect(pack(credit, [], art, render, { ...head, ...invalid })).rejects.toThrow('头部热区')
  }
  const { sampleTime } = await import('../../appearance/atomic')
  for (const [key, marker, time] of [['duet:give', 'release', 400], ['duet:open', 'catch', 800]] as const) {
    art[key] = { ...idle(), grid: { columns: 2, rows: 2, first: 1, last: 3, fps: 10,
      mark: { id: marker, frame: 1, x: .3, y: .6 } } }
    const files = await pack(credit, ['duet'], art, render, head)
    const cut = parse(files, 'bindings.json')[key][0]
    expect(sampleTime({ start: 100, end: 400 }, cut, time, {
      durationMs: 1200, markers: [{ id: marker, atMs: time }],
    })).toBe(101)
  }
})
