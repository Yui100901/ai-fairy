import { expect, it, vi } from 'vitest'
import { contentBounds, exactStrip, projectContact, sampleFrame, sampleTime, stripRange, type Cut } from './atomic'
import { selectAsset, type Candidate, type Plan } from './pack'
import type { RenderFrame } from './frame'

const cut: Cut = { mode: 'hold', firstFrame: 0, lastFrame: 23, markers: [
  { id: 'give', atMs: 400, x: .25, y: .75 },
  { id: 'land', atMs: 900, x: .5, y: .8 },
] }
const asset: Candidate = {
  assetId: 4, kind: 'strip', frameCount: 48, fps: 20, perStrip: 6,
  hasAudio: false, hasPoster: false, cut,
}
const plan: Plan = {
  requestedAction: 'picnic:bite', resolvedAction: 'picnic:bite', regions: [],
  idleStillId: null, posterAvailable: false, candidates: [asset],
}

it('samples inclusive cuts at absolute times and jumps across strip boundaries without integrating deltas', () => {
  expect(stripRange(asset)).toMatchObject({ start: 0, end: 1200 })
  expect([-2, 0, 49, 50, 299, 300, 400, 1110, 1150, 1200, 60000].map(t => sampleFrame(asset, t)))
    .toEqual([0, 0, 0, 1, 5, 6, 8, 22, 23, 23, 23])
  const next: Candidate = { ...asset, cut: { ...cut, mode: 'loop', firstFrame: 24, lastFrame: 47 } }
  expect([0, 1199, 1200, 2600, 0].map(t => sampleFrame(next, t))).toEqual([24, 47, 24, 28, 24])
  expect(() => sampleFrame({ ...asset, cut: { ...cut, lastFrame: 48 } }, 0)).toThrow()
  expect(() => sampleFrame(asset, NaN)).toThrow()
  const fractional = { ...asset, fps: 29.97, cut: { ...cut, firstFrame: 1, lastFrame: 45 } }
  expect(sampleFrame(fractional, 28 * 1000 / 29.97)).toBe(29)
})

it('maps piecewise anchors, supports repeat seeks and rejects unavailable or reversed contacts', () => {
  const timing = { durationMs: 2000, markers: [{ id: 'give', atMs: 500 }, { id: 'land', atMs: 1500 }] }
  expect([0, 500, 1000, 1500, 2000, 1000].map(t => sampleFrame(asset, t, timing))).toEqual([0, 8, 13, 18, 23, 13])
  const range = stripRange(asset)
  expect(() => sampleTime(range, cut, 1600, { ...timing, markers: [...timing.markers].reverse() })).toThrow()
  expect(() => sampleTime(range, cut, 1600, { ...timing, markers: [{ id: 'missing', atMs: 500 }] })).toThrow()
})

it('computes mirrored contact coordinates from this visible frame and excludes coarse fallback choices', () => {
  const data = new Uint8ClampedArray(4 * 8 * 8)
  data[(8 + 1) * 4 + 3] = 24
  data[(8 * 4 + 4) * 4 + 3] = 255
  data[3] = 23
  const bounds = contentBounds({ mask: () => ({ width: 8, height: 8, data }) } as RenderFrame)!
  expect(bounds).toEqual({ x: .125, y: .125, width: .5, height: .5 })
  expect(projectContact(asset, 'give', bounds, false)).toEqual({ x: .25, y: .5 })
  expect(projectContact(asset, 'give', bounds, true)).toEqual({ x: .75, y: .5 })
  expect(exactStrip(plan, asset, 'give')).toBe(true)
  expect(exactStrip(plan, asset, 'no-match')).toBe(false)
  expect(exactStrip({ ...plan, resolvedAction: 'core:idle' }, asset, 'give')).toBe(false)
  for (const kind of ['still', 'video'] as const) {
    const coarse = { ...asset, kind }
    expect(exactStrip({ ...plan, candidates: [coarse] }, coarse, 'give')).toBe(false)
  }
  const absent = { ...asset, cut: { ...cut, markers: [{ id: 'give', atMs: 400 }] } }
  expect(exactStrip({ ...plan, candidates: [absent] }, absent, 'give')).toBe(false)
})

it('weights individual cuts, excludes the previous variant and keeps histories local to mode and owner', () => {
  const candidates = [1, 7, 2].map((weight, variant) => ({ ...asset, weight, variant }))
  const pool = { ...plan, candidates }
  const history = new Map()
  const pick = (r: number, mode = '2d') => selectAsset(pool, history, mode, () => r).variant
  expect(pick(.79)).toBe(1)
  expect(pick(.25)).toBe(0)
  expect(pick(.95)).toBe(2)
  expect(pick(.95, '3d')).toBe(2)
  expect(selectAsset(pool, new Map(), '2d', () => .95).variant).toBe(2)
  const random = vi.fn()
  expect(selectAsset(plan, history, '2d', random)).toBe(asset)
  expect(random).not.toHaveBeenCalled()
  const legacy = Array.from({ length: 256 }, (_, assetId) => ({ ...asset, assetId }))
  expect(selectAsset({ ...plan, candidates: legacy }, new Map(), '2d', () => .999).assetId).toBe(255)
})
