// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Fairy } from '../appearance/Fairy'
import { getFrame } from '../appearance/frame'
import { testPng } from '../appearance/pngFixture'
import { defaults, type InteractionMap } from '../profiles/model'
import { pets } from '../preview/model'
import { FloatingPet } from './FloatingPet'
import { memberHit, partSignal, sameHit } from './gesture'
import { applyPeek } from './peekGeometry'

const invoke = vi.hoisted(() => vi.fn())
const send = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('../psychology/useMind', () => ({
  useWindowMind: () => ({ status: 'disabled', mind: { enabled: false, revision: 1, catalogRevision: 3 } }),
  useActivity: vi.fn(),
}))
vi.mock('../profiles/useProfiles', () => ({ useVisual: () => ({ value: visual }) }))
vi.mock('./lines', () => ({ useWindowLines: () => ({ detail: vi.fn(), gesture: send }) }))
vi.mock('../social/useLife', () => ({
  useMyLife: () => undefined,
  useLife: () => ({ prefs: {}, placement: vi.fn(), control: vi.fn(), head: vi.fn(), attention: { attention: {} } }),
}))
vi.mock('./dock', async original => ({
  ...await original<typeof import('./dock')>(),
  useDock: () => ({ active: true, peek: 'left' }),
  usePeek: () => true,
}))
const owner = defaults().pets[0]!
const left = 'interaction:edge-peek-left'
const right = 'interaction:edge-peek-right'
const map: InteractionMap = {
  zones: { 'red-ear': 'ear-left' },
  gestures: { 'ear-left': ['tap', 'grip', 'prop', 'release'], head: ['tap'] },
}
const visual = { ...owner, revision: 8, packId: 'single', interactionMap: map }
const ear = { id: 'red-ear', action: 'core:idle', base: 'head', shape: 'ellipse', priority: 12,
  x: .663, y: .234, width: .126, height: .173, accepts: ['touch', 'prop', 'grip'] }
let alpha = 255

beforeEach(() => {
  vi.useFakeTimers()
  alpha = 255
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(alpha) }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function show(action = left, kind = 'original') {
  let revision = 8
  let packId = 'single'
  let finish: (() => void) | undefined
  invoke.mockImplementation(async (command: string, args: { packId: string; assetId?: number }) => {
    if (command === 'resolve_pack_action') return {
      requestedAction: action, resolvedAction: 'core:idle', regions: [], reason: '无专用素材',
      catalogRevision: 3, posterAvailable: true, idleStillId: 0,
      candidates: [{ kind: 'still', frameCount: 1, assetId: 0, fps: 1, perStrip: 6, hasAudio: false, hasPoster: false }],
      peekTouch: kind === 'absent' || args.packId !== 'single' ? undefined : {
        petId: owner.id, revision, assetId: kind === 'different' ? 1 : 0, zones: map.zones,
        hotspots: kind === 'blocked' ? [ear, { ...ear, id: 'pin', priority: 13, accepts: ['prop'] }] : [ear],
      },
    }
    if (command === 'read_pack_still' && !(kind === 'poster' && args.assetId === 0)) {
      if (kind === 'pending' && args.packId === 'single') await new Promise<void>(resolve => { finish = resolve })
      return testPng()
    }
    throw Error('missing')
  })
  const view = () => <Fairy target="desktop/0" purpose="desktop" appearance={owner.appearance} instanceId={owner.id}
    ownerRevision={revision} sourceId="builtin" pose="idle" action={action} packId={packId} size={164} />
  const desktop = kind === 'desktop'
  const ui = render(desktop ? <FloatingPet pet={pets[0]} host={{
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(), interaction: vi.fn(),
  }} /> : view())
  await act(async () => { await vi.advanceTimersByTimeAsync(desktop ? 240 : 0) })
  const canvas = ui.container.querySelector('canvas')!
  const x = action === left ? -36 : 36
  canvas.getBoundingClientRect = () => new DOMRect(x, 0, 164, 164)
  if (!desktop) applyPeek(canvas, { inset: .22 })
  const hit = (id: string = owner.id, rev = revision, pose = action, current = map, catalog = 3) =>
    memberHit(canvas, x + 116.666, 52.666, id, 0, rev, current, pose, catalog)
  const update = async (pack = 'single') => {
    packId = pack
    revision++
    ui.rerender(view())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  }
  return { hit, canvas, update, finish }
}

it.each([left, right])('accepts a marked tap on the translated %s without promoting the still', async action => {
  const { hit, canvas } = await show(action)
  const frame = getFrame(canvas)!
  expect(frame.fallback).toBe('静态图')
  expect(frame.interaction).toMatchObject({ request: action, selected: 'core:idle', reason: '无专用素材' })
  expect(frame.flat?.stillAction).toBeUndefined()
  expect(frame.flat?.gripAt).toBeUndefined()
  expect(frame.hotspotAt).toBeUndefined()
  const point = hit()!
  expect(point).toMatchObject({ pose: action, partId: 'ear-left', hotspot: { id: 'red-ear', accepts: ['touch'] } })
  expect(partSignal(point, map, 'tap')).toEqual({ partId: 'ear-left', gesture: 'tap' })
  for (const gesture of ['prop', 'grip', 'release'] as const) expect(partSignal(point, map, gesture)).toBeUndefined()
  expect(sameHit(point, hit())).toBe(true)
  expect(sameHit(point, hit(owner.id, 8, 'idle'))).toBe(false)
  expect(hit('another')?.partId).toBeUndefined()
  expect(hit(owner.id, 9)?.partId).toBeUndefined()
  expect(hit(owner.id, 8, action, map, 4)?.partId).toBeUndefined()
  expect(sameHit(point, { ...point, catalogRevision: 4 })).toBe(false)
  expect(hit(owner.id, 8, action, { ...map, zones: { 'red-ear': 'head' } })?.partId).toBeUndefined()
  alpha = 0
  expect(hit()).toBeNull()
  alpha = 255
  applyPeek(canvas, { inset: .22, clip: { left: .2, right: .2 } })
  expect(hit()).toBeNull()
  applyPeek(canvas)
  expect(hit()?.partId).toBeUndefined()
})

it.each(['absent', 'different', 'poster', 'blocked'])('rejects a %s original or occluded mark', async kind => {
  const { hit } = await show(left, kind)
  expect(hit()).toMatchObject({ zone: 'head', partId: undefined, hotspot: undefined })
})

it('renews the original on an owner revision and cancels any press from the old one', async () => {
  const { hit, update } = await show()
  const before = hit()!
  await update()
  expect(hit()?.partId).toBe('ear-left')
  expect(sameHit(before, hit())).toBe(false)
  expect(hit(owner.id, 8)?.partId).toBeUndefined()
})

it('retires a pending proof on a wardrobe change even if the new asset ID is identical', async () => {
  const { hit, canvas, update, finish } = await show(left, 'pending')
  expect(hit()).toBeNull()
  await update('replacement')
  const current = getFrame(canvas)
  expect(current?.fallback).toBe('静态图')
  await act(async () => { finish!(); await vi.advanceTimersByTimeAsync(0) })
  expect(getFrame(canvas)).toBe(current)
  expect(hit()).toMatchObject({ zone: 'head', partId: undefined, hotspot: undefined })
})

it('routes the Windows replay point through the collapsed desktop surface before expansion', async () => {
  const { canvas } = await show(left, 'desktop')
  const button = canvas.closest('button')!
  const pointer = { pointerType: 'mouse', pointerId: 7, button: 0, isPrimary: true,
    clientX: 80.666, clientY: 52.666, detail: 1 }
  expect(getFrame(canvas)?.interaction?.request).toBe(left)
  fireEvent.pointerDown(button, { ...pointer, buttons: 1 })
  fireEvent.pointerUp(button, pointer)
  fireEvent.click(button, pointer)
  expect(send).toHaveBeenCalledExactlyOnceWith('head', 0, false, 'red-ear', undefined,
    { partId: 'ear-left', gesture: 'tap' })
})
