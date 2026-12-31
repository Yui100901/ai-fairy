// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { validateActionLibrary } from '../appearance/actionProtocol'
import type { CatalogItem } from '../appearance/catalog'
import type { Hotspot } from '../appearance/hotspots'
import type { Desktop } from '../desktop'
import { defaults } from '../profiles/model'
import { beatAt, prepareSingle, reference } from '../runtime/single'
import { addGroup, blankDocument, copyDocument, simulation } from '../studio/actions/builder'
import type { Question } from './StoryChoice'
import { usePropOffers } from './propOffers'
import { usePublishedPins } from './publishedPins'

const pet = defaults().pets[0]!
function fixture() {
  const doc = blankDocument('mail')
  const group = addGroup(doc.library, 'receipt')
  const item: CatalogItem = { ...group, kind: 'composite', sourceId: doc.library.id, sourceKind: 'studio',
    actionId: group.id, version: 1, broadcast: false, composite: group }
  return { doc, item, group, choice: group.segments[0]!.choice! }
}
const idle: Hotspot = { id: 'star-idle', action: 'core:idle', accepts: ['prop'], base: 'body', shape: 'ellipse',
  priority: 4, x: .2, y: .4, width: .1, height: .1 }
const star = { ...idle, action: 'core:playing', id: 'star' }
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('keeps the signed exit in a copied document, validates its target and rehearses both branches silently', () => {
  const { doc, choice, group } = fixture()
  const { library } = copyDocument(JSON.parse(JSON.stringify(doc)), 'stars')
  expect(validateActionLibrary(library)).toEqual({ ok: true, value: library })
  expect(library.composites[0]!.segments[0]!.choice?.receive).toEqual(choice.receive)
  expect(simulation(doc.library, false).composites[0]!.segments.at(-1)?.id).toBe('hide')
  expect(simulation(doc.library, false, { [group.id + '/start']: 'share' }).composites[0]!.segments.at(-1)?.id).toBe('share')
  for (const invalid of [
    { option: 'missing' }, { atMs: 0, durationMs: 1400 }, { action: 'core:happy' },
    { hotspot: '坏编号' }, { idleHotspot: null }, { extra: true },
  ]) {
    const value = structuredClone(doc.library)
    Object.assign(value.composites[0]!.segments[0]!.choice!.receive!, invalid)
    const result = validateActionLibrary(value)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.some(error => error.path.includes('choice.receive'))).toBe(true)
  }
})

it('admits the first valid hit only while the actual body, binding and question overlap', async () => {
  const { item, choice } = fixture()
  Object.assign(choice.receive!, { atMs: 1800, durationMs: 2000 })
  const play = await prepareSingle(item, pet, 'shortcut', false, async (_, __, id) => id)
  expect(play.receipt?.(500)).toBeUndefined()
  expect(beatAt(play, 1400)?.next).toBe(1800)
  expect(beatAt(play, 1800)?.next).toBe(3800)
  expect(play.receipt?.(1800)).toEqual(choice.receive)
  expect(play.respond?.('start', 1799, { receive: 'star' })).toBeUndefined()
  expect(play.respond?.('start', 3800, { receive: 'star' })).toBeUndefined()
  expect(play.respond?.('start', 1800, { receive: 'sleeve' })).toBeUndefined()
  expect(beatAt(play, 6100)?.message).toBe('那我先收好啦。')
  const accepted = play.respond!('start', 1800, { receive: 'star' })!
  expect(play.respond?.('start', 1800, { answer: 'hold' })).toBeUndefined()
  expect(play.receipt?.(1801)).toBeUndefined()
  expect(beatAt(accepted, 6100)?.message).toBe('收到啦，晚安！')
  const substitute = await prepareSingle(item, pet, 'shortcut', true, async () => 'core:idle')
  expect(substitute.receipt?.(1800)).toBeUndefined()
  expect(substitute.respond?.('start', 1800, { receive: 'star' })).toBeUndefined()
  expect(substitute.respond?.('start', 1800, { answer: 'hold' })?.path?.[1]?.id).toBe('hide')
  const auto = await prepareSingle({ ...item, entries: ['rule'] }, pet, 'rule', false, async (_, __, id) => id)
  expect(auto.respond).toBeUndefined()
  expect(beatAt(auto, 6100)?.message).toBe('那我先收好啦。')
})

it('consumes a prop without borrowing another member, stale press or old question', () => {
  const { choice } = fixture()
  const accept = vi.fn()
  const current: Question = { key: 'ticket-1', answer: vi.fn(), choice, receive: { ...choice.receive!, member: 1, accept } }
  const { result, rerender } = renderHook((q: Question) => usePropOffers(q, {}, false, 'a'), { initialProps: current })
  act(() => {
    result.current.press(star, 0)
    expect(result.current.release(star, 0)).toBe(true)
    result.current.press(star, 1)
    result.current.release(undefined, 1)
    result.current.press(star, 1)
    result.current.release({ ...star, action: 'core:idle' }, 1)
    result.current.press(star, 1)
    result.current.cancel()
    result.current.release(star, 1)
    result.current.press(star, 1)
  })
  rerender({ ...current, key: 'ticket-2' })
  act(() => { result.current.release(star, 1) })
  expect(accept).not.toHaveBeenCalled()
  act(() => {
    result.current.press(star, 1)
    result.current.release(star, 1)
    result.current.release(star, 1)
  })
  expect(accept).toHaveBeenCalledOnce()
})

it('allows two slow taps and a pause only for a live opted-in published shortcut', async () => {
  const { item } = fixture()
  const visual = { ...pet, shortcuts: [reference(item)] }
  const desktop = {
    shortcut: vi.fn(async () => item),
    resolveSingle: vi.fn(async (_pet, _source, action) => action),
    watchCatalog: vi.fn(async () => () => {}),
  } as unknown as Desktop
  const { result, rerender } = renderHook((enabled: boolean) => {
    const pins = usePublishedPins(visual, desktop, false, false)
    return { pins, offers: usePropOffers(pins.question, pins, enabled && !pins.frame, 'a') }
  }, { initialProps: false })
  const tap = (spot = idle) => {
    let consumed = false
    act(() => {
      result.current.offers.press(spot)
      consumed = result.current.offers.release(spot)
    })
    return consumed
  }
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
  expect(tap()).toBe(false)
  expect(desktop.shortcut).not.toHaveBeenCalled()
  rerender(true)
  await advance(0)
  expect(tap()).toBe(true)
  await advance(200)
  tap()
  await advance(500)
  expect(result.current.pins.frame).toBeUndefined()
  expect(tap({ ...idle, id: 'sleeve' })).toBe(false)
  tap()
  await advance(550)
  tap()
  expect(result.current.offers.guarding).toBe(true)
  act(() => result.current.offers.cancel())
  await advance(500)
  expect(result.current.pins.frame).toBeUndefined()
  tap()
  await advance(550)
  tap()
  await advance(399)
  expect(result.current.pins.frame).toBeUndefined()
  await advance(1)
  expect(result.current.pins.frame?.action).toBe('core:playing')
  expect(result.current.pins.question).toBeUndefined()
  await advance(1400)
  expect(result.current.pins.question?.receive?.hotspot).toBe('star')
  const stale = result.current.pins.question!
  tap(star)
  act(() => stale.answer('hold'))
  await advance(4600)
  expect(result.current.pins.frame?.message).toBe('收到啦，晚安！')
})

it('retires a late invitation on withdrawal, drag or role switch during preflight', async () => {
  const invitation = () => 'mail/mail:receipt' as const
  let valid!: () => boolean
  const invite = vi.fn(async (_id, _zone, check) => { valid = check; await new Promise(() => {}) })
  const { result, rerender } = renderHook((id: string) =>
    usePropOffers(undefined, { invitation, invite }, true, id), { initialProps: 'a' })
  const tap = () => act(() => {
    result.current.press(idle)
    result.current.release(idle)
  })
  tap()
  act(() => vi.advanceTimersByTime(450))
  tap()
  act(() => vi.advanceTimersByTime(400))
  expect(valid()).toBe(true)
  rerender('b')
  expect(valid()).toBe(false)
  tap()
  act(() => vi.advanceTimersByTime(500))
  tap()
  act(() => vi.advanceTimersByTime(1900))
  expect(result.current.guarding).toBe(false)
  expect(valid()).toBe(false)
})
