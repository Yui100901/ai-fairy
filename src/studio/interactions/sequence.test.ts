import { expect, it, vi } from 'vitest'
import { rasterize } from './paint'
import { hotspotAt } from '../../appearance/hotspots'
import { issue, mirror, pack, slots, type Art } from './kit'
import { trace, resolveStep } from './gestureTrace'
import { layout, order } from './sequence'
import fixture from './rebound.fixture.json'

const credit = { name: '回弹', author: '', license: '' }
const idle = { picture: { width: 2, height: 2, file: new File([], 'hidden.png') } }
const slot = slots.find(row => row.id === 'interaction:land-hard')!
const art: Art = {
  picture: { ...idle.picture, width: 6 },
  grid: { columns: 3, rows: 1, first: 0, last: 2, fps: 20, sequence: '0×2 1×2 2×3', mark: { frame: 6, id: 'foot', x: .5, y: 1 } },
  hotspots: [{ action: slot.id, id: 'foot', x: .25, y: .7, width: .5, height: .3,
    shape: 'rect', base: 'body', priority: 0, accepts: ['touch'], firstFrame: 4, lastFrame: 6 }],
}
const render = async () => new Uint8Array([1])

it('compiles three drawings into the same seven samples, contacts and hotspots imported by Rust', async () => {
  expect(layout(art)).toMatchObject({ originals: 3, ms: 350, frames: [0, 0, 1, 1, 2, 2, 2], bytes: 112 })
  expect(order({ ...art.grid!, sequence: '2,1,0,1*2' })).toEqual([2, 1, 0, 1, 1])
  const files = await pack(credit, ['flight'], { 'core:idle': idle, [slot.id]: art }, render)
  for (const [path, doc] of Object.entries(fixture))
    expect(JSON.parse(new TextDecoder().decode(files.get(path) as Uint8Array))).toEqual(doc)
  expect(hotspotAt(art.hotspots!, .5, .8, slot.id, 3)).toBeUndefined()
  expect(hotspotAt(art.hotspots!, .5, .8, slot.id, 6)?.id).toBe('foot')
  expect(mirror(art).hotspots).toEqual(art.hotspots)
  expect(mirror({ ...art, hotspots: [{ ...art.hotspots![0]!, x: .125 }] }).hotspots![0]!.x).toBe(.375)
})

it('rejects invalid references, excessive sheets, invalid zones and cross-action duplicates', async () => {
  for (const sequence of ['3', '0×2 1×0', 'bad', '1×4097', '0×3000 2×2000', '0×2'])
    expect(issue(slot, { ...art, grid: { ...art.grid!, sequence } })).toBeTruthy()
  expect(issue(slot, { ...art, picture: { ...art.picture, width: 12288, height: 4096 } })).toContain('超过')
  const zone = art.hotspots![0]!
  for (const patch of [{ x: .8 }, { lastFrame: 7 }, { action: 'core:idle' }])
    expect(issue(slot, { ...art, hotspots: [{ ...zone, ...patch }] })).toContain('热区')
  await expect(pack(credit, ['flight'], { [slot.id]: art, 'core:idle': { ...idle,
    hotspots: [{ ...zone, action: 'core:idle', firstFrame: 0, lastFrame: 0 }] } }, render)).rejects.toThrow('唯一')
})

it('replays real phase boundaries and defaults without dispatching desktop commands', () => {
  const phases = (kind: Parameters<typeof trace>[0]) => trace(kind, kind === 'gentle'
    ? [[0, 'falling'], [90, 'land-soft']] : [[0, 'airborne'], [120, 'falling'], [480, 'land-hard']]).map(step => step.stage)
  expect(trace('heavy').at(-1)?.stage).toBe('release')
  expect(phases('slow')).toEqual([])
  expect(phases('rapid')).toEqual([])
  expect(phases('shake')).toContain('shake')
  expect(phases('shake')).toContain('long')
  expect(phases('gentle')).toContain('land-soft')
  expect(phases('heavy')).toContain('land-hard')
  expect(phases('grab').filter(k => k.startsWith('land-'))).toHaveLength(0)
  expect(phases('grab').filter(k => k === 'lift')).toHaveLength(2)
  expect(phases('wake')).toEqual(['sleep-enter', 'sleep-deep', 'sleep-call', 'sleep-rise', 'idle'])
  expect(trace('offer').at(-2)?.note).not.toContain('可签收')
  expect(trace('offer').at(-1)?.note).toContain('超时')
  expect(resolveStep({ 'core:idle': idle }, 'land-hard').key).toBe('core:idle')
  expect(resolveStep({ [slot.id]: art }, 'land-hard').key).toBe(slot.id)
})

it('keeps padding transparent and outside the playback clock for a 67-frame strip', async () => {
  const picture = { ...idle.picture, width: 256, height: 256 }
  const grid = { columns: 1, rows: 1, first: 0, last: 0, fps: 10, sequence: '0×67' }
  const strip = { picture, grid }
  expect(layout(strip)).toMatchObject({
    columns: 34, rows: 2, frameCount: 67, first: 0, last: 66, ms: 6700, bytes: 68 * 256 * 256 * 4,
  })
  const drawImage = vi.fn(), setTransform = vi.fn()
  const ctx = { drawImage, setTransform, save() {}, restore() {},
    canvas: { toBlob: (done: (blob: Blob) => void) => done(new Blob(['synthetic'])) } }
  vi.stubGlobal('createImageBitmap', async () => ({ ...picture, close() {} }))
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
  try {
    const files = await pack(credit, ['flight'], { 'core:idle': idle, [slot.id]: strip },
      item => item.grid ? rasterize(item) : render())
    const read = (path: string) => JSON.parse(new TextDecoder().decode(files.get(path) as Uint8Array))
    expect(read('appearance.json').assets[slot.key]).toMatchObject({ columns: 34, rows: 2, frameCount: 67 })
    expect(read('bindings.json')[slot.id][0]).toMatchObject({ firstFrame: 0, lastFrame: 66 })
    expect(drawImage).not.toHaveBeenCalled()
    const generate = files.get('art/' + slot.key + '.png')
    if (typeof generate !== 'function') throw Error('missing sheet')
    await generate()
    expect(drawImage).toHaveBeenCalledTimes(67)
    expect(setTransform).toHaveBeenLastCalledWith(1, 0, 0, 1, 32 * 256, 256)
  } finally { vi.unstubAllGlobals() }
  const mark = { id: 'foot', frame: 67, x: .5, y: 1 }
  expect(issue(slot, { picture, grid: { ...grid, mark } })).toContain('接点')
  // 67 samples fit 96 Mi pixels individually. No legal rectangle fits
  // fewer than 70 cells at this scale, so allocation must fail.
  expect(issue(slot, { grid, picture: { ...picture, width: 1200, height: 1200 } })).toContain('超过')
})
