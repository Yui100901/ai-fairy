// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { hotspotAt, validHotspots, type Hotspot } from '../appearance/pack'
import type { SpatialZone } from '../appearance/spatial'
import type { InteractionMap } from '../profiles/model'
import { locationOf, memberHit, partSignal, sameHit } from './gesture'
import { readMask } from './hitMap'
import { applyPeek } from './peekGeometry'

const sleeve: Hotspot = {
  id: 'sleeve', action: 'core:idle', base: 'body', shape: 'rect', priority: 1,
  accepts: ['touch'], x: .1, y: .1, width: .7, height: .8,
}
const prop: Hotspot = {
  ...sleeve, id: 'star', shape: 'ellipse', priority: 8, accepts: ['prop', 'grip'],
  firstFrame: 1, lastFrame: 3, x: .1, y: .2, width: .4, height: .4,
}
const zones = [sleeve, prop, { ...prop, id: 'later' }]
afterEach(() => vi.restoreAllMocks())

it('binds by the declared zone mapping, never by a matching zone name, and respects input permissions', () => {
  const canvas = document.createElement('canvas')
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  const frame: RenderFrame = {
    aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, regions: [], alphaAt: () => 255,
    hotspotAt: () => prop, copyTo() {},
  }
  setFrame(canvas, frame)
  const map: InteractionMap = { gestures: { star: ['tap'], hand: ['tap', 'grip', 'release', 'prop'] } }
  const hit = () => memberHit(canvas, 40, 50, 'pet', 1, 3, map, 'idle')!
  expect(hit().partId).toBeUndefined()
  map.gestures!.body = ['tap']
  expect(hit().partId).toBe('body')
  map.zones = { star: 'hand' }
  const point = hit()
  expect(point.partId).toBe('hand')
  expect(partSignal(point, map, 'tap')).toBeUndefined()
  for (const gesture of ['prop', 'grip', 'release'] as const)
    expect(partSignal(point, map, gesture)).toEqual({ partId: 'hand', gesture })
  map.zones.star = 'tail'
  expect(sameHit(point, hit())).toBe(false)
  setFrame(canvas, { ...frame, placeholder: true })
  expect(hit()).toBeNull()
  setFrame(canvas, { ...frame, fallback: 'loading' })
  expect(hit().partId).toBeUndefined()
})

it('picks through the current camera only after undoing the member rotation, reflection, clip and alpha', () => {
  const canvas = document.createElement('canvas')
  const parent = document.createElement('div')
  parent.append(canvas)
  parent.style.rotate = '90deg'
  canvas.style.transform = 'scaleX(-1)'
  canvas.getBoundingClientRect = () => new DOMRect(20, 30, 200, 200)
  const zone: SpatialZone = { id: 'ear-rim', partId: 'ear-left', base: 'head', target: 'bone:ear',
    accepts: ['touch', 'prop'], priority: 3 }
  const map: InteractionMap = { spatial: [zone], gestures: { 'ear-left': ['tap'] } }
  const pick = vi.fn<NonNullable<RenderFrame['spatial']>['pick']>(() => ({
    target: zone.target, local: [0, 0, 0], root: [0, 0, 0], via: 'skin', zone,
  }))
  const frame: RenderFrame = {
    aspect: 2, rect: { x: 0, y: .25, width: 1, height: .5 }, regions: [], spatial: { pick },
    hotspotAt: vi.fn(() => sleeve), alphaAt: u => u > .7 ? 0 : 255, copyTo() {},
  }
  setFrame(canvas, frame)
  const hit = (u = .25, v = .4, action = 'idle') =>
    memberHit(canvas, 20 + 200 * (1 - v), 30 + 200 * (1 - u), 'pet', 1, 2, map, action)
  expect(hit(.9)).toBeNull()
  expect(hit(.3, .1)).toBeNull()
  expect(pick).not.toHaveBeenCalled()
  const point = hit()!
  expect(pick).toHaveBeenCalledWith(expect.closeTo(.25), expect.closeTo(.4), map.spatial)
  expect(point).toMatchObject({ spatial: zone, partId: 'ear-left', pose: 'core:idle', zone: 'head' })
  expect(locationOf(point)).toEqual({ id: zone.id, action: 'core:idle', accepts: zone.accepts })
  expect(partSignal(point, map, 'tap')).toEqual({ partId: 'ear-left', gesture: 'tap' })
  expect(sameHit(point, hit(.25, .4, 'happy'))).toBe(false)
  expect(sameHit(point, { ...point, spatial: { ...zone, target: 'bone:other' } })).toBe(false)
  pick.mockReturnValueOnce({ target: 'mesh:hat', local: [0, 0, 0], root: [0, 0, 0], via: 'surface' })
  expect(hit()?.partId).toBeUndefined()
  expect(frame.hotspotAt).not.toHaveBeenCalled()
  pick.mockClear()
  map.spatial = []
  expect(hit()?.spatial).toBeUndefined()
  map.spatial = [zone]
  applyPeek(canvas, { inset: 0, clip: { left: .3, right: .3 } })
  expect(hit()).toBeNull()
  expect(pick).not.toHaveBeenCalled()
})

it('validates bounds against every crop and rejects malformed semantic data', () => {
  const range = (action: string) => action === 'core:idle' ? { first: 1, last: 3 } : undefined
  expect(validHotspots(zones, range)).toBe(true)
  expect(validHotspots([null], range)).toBe(false)
  for (const invalid of [{ x: Infinity }, { y: NaN }, { width: 0 }, { height: 1 }, { id: '../bad' },
    { firstFrame: null }, { lastFrame: undefined }, { firstFrame: 0 }, { firstFrame: 3, lastFrame: 2 },
    { action: 'core:dragging' }, { priority: 256 }, { weight: 1 }, { accepts: ['grip', 'grip'] }]) {
    expect(validHotspots([{ ...prop, ...invalid }], range)).toBe(false)
  }
  expect(validHotspots([prop, prop])).toBe(false)
  expect(validHotspots(Array.from({ length: 65 }, (_, i) => ({ ...sleeve, id: String(i) })))).toBe(false)
  expect(hotspotAt(zones, .3, .4, 'core:idle', 0)).toBe(sleeve)
  expect(hotspotAt(zones, .3, .4, 'core:idle', 3)).toBe(prop)
  expect(hotspotAt(zones, .3, .4, 'core:touched', 3)).toBeUndefined()
  expect(hotspotAt(zones, .1, .2, 'core:idle', 1)).toBe(sleeve)
})

it.each([77, 100, 180])('picks the painted prop and mirrors the pixel mask at %i%%', size => {
  const root = document.createElement('div')
  const left = document.createElement('canvas'), right = document.createElement('canvas')
  root.append(left, right)
  const shift = size + 12
  Object.defineProperties(root, { clientWidth: { value: size + shift }, clientHeight: { value: size } })
  vi.spyOn(left, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, size, size))
  vi.spyOn(right, 'getBoundingClientRect').mockReturnValue(new DOMRect(shift, 0, size, size))
  right.style.transform = 'scaleX(-1)'
  const frame: RenderFrame = {
    aspect: 2, rect: { x: 0, y: .25, width: 1, height: .5 }, regions: [],
    hotspotAt: (u, v) => hotspotAt(zones, u, (v - .25) * 2, 'core:idle', 2),
    alphaAt(u) { return u >= .2 && u < .27 ? 0 : 255 },
    copyTo() {},
  }
  setFrame(left, frame)
  setFrame(right, frame)
  const hit = (x: number, y = .45, mirror = false) => memberHit(mirror ? right : left,
    mirror ? shift + (1 - x) * size : x * size, y * size, 'pet-1', mirror ? 1 : 0, 10)
  const candidate = hit(.32)!
  expect(candidate).toMatchObject({ hotspot: { id: 'star' }, zone: 'body', petId: 'pet-1', member: 0, revision: 10 })
  expect(candidate).not.toHaveProperty('clientX')
  expect(hit(.32, .45, true)?.hotspot).toBe(prop)
  expect(hit(.6)?.hotspot).toBe(sleeve)
  expect(hit(.22)).toBeNull()
  expect(hit(.22, .45, true)).toBeNull()
  expect(hit(.32, .12)).toBeNull()
  expect(sameHit(candidate, hit(.33))).toBe(true)
  expect(sameHit(candidate, hit(.33, .45, true))).toBe(false)
  expect(sameHit(candidate, { ...candidate, revision: 11 })).toBe(false)
  expect(sameHit(candidate, hit(.6))).toBe(false)
  const rows = readMask(root)
  const row = rows[Math.floor(size * .45)]!
  expect(row).toHaveLength(8)
  expect(row.slice(2, 6)).toEqual([Math.round(.27 * size), size, shift, shift + Math.round(.73 * size)])
  applyPeek(left, { inset: 0, clip: { left: .4, right: .4 } })
  expect(hit(.32)).toBeNull()
  expect(readMask(root)[Math.floor(size * .45)]![0]).toBe(shift)
  setFrame(right, { ...frame, placeholder: true })
  expect(hit(.32, .45, true)).toBeNull()
  expect(readMask(root)[Math.floor(size * .45)]).toEqual([])
  setFrame(right, null)
  expect(readMask(root)[Math.floor(size * .45)]).toEqual([])
})
