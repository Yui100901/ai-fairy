// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { touchMemory, useTouchMood } from './touchMood'
import { suspension, useLift } from './lift'

import { initialState } from '../psychology/engine'
import { builtinPresets } from '../psychology/presets'
import { touchSettings } from './touchPsychology'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('tracks independent tap cadence, expiry and personality once per original', () => {
  const random = vi.fn(() => .4)
  const a = touchMemory(random), b = touchMemory(random)
  for (let i = 1; i <= 13; i++) {
    const at = i * 100 + (i > 5 ? 17900 : 0)
    const next = a.feed(at, 'poke', 'brave')!
    expect(next.count).toBe(i)
    expect(next.quick).toBe(i <= 5 ? i : i - 5)
    expect(next.expires - at).toBe(i < 3 ? 5000 : i < 13 ? 20000 : 60000)
    expect(next.mood).toBe(i < 3 ? undefined : i < 6 ? 'curious' : i < 13 ? 'weary' : 'angry')
    if (i === 3) expect(b.feed(at, 'poke')?.count).toBe(1)
  }
  expect(a.feed(79000, 'poke')).toMatchObject({ mood: 'angry', expires: 79200 })
  expect(random).toHaveBeenCalledTimes(1)
  expect(a.feed(79200, 'poke')).toMatchObject({ count: 1, round: 2 })
  expect(b.feed(5300, 'poke')?.count).toBe(1)
  b.feed(5400, 'poke')
  b.feed(5500, 'poke')
  expect(b.feed(25501, 'poke')?.count).toBe(1)
})

it('calms gradually, settles once and discards the previous owner on revocation', () => {
  const { feed, clear } = touchMemory()
  for (let i = 1; i <= 3; i++) feed(i, 'poke')
  expect(feed(10, 'comfort')).toMatchObject({ comfort: 1, expires: 8010 })
  expect(feed(20, 'comfort')).toMatchObject({ count: 0, mood: 'soothed' })
  expect(feed(30, 'comfort')).toBeUndefined()
  feed(40, 'poke')
  clear()
  expect(feed(41, 'poke')?.count).toBe(1)
})

it('rejects chat, busy and stale touches and never replays a missed phase', () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const line = vi.fn(), ordinary = vi.fn()
  const props = { id: 'a', allowed: true, busy: false }
  const { result, rerender } = renderHook(({ id, allowed, busy }) =>
    useTouchMood(id, allowed, busy, 'shy', line), { initialProps: props })
  act(() => {
    result.current.body(1, ordinary)
    vi.advanceTimersByTime(250)
    result.current.body(2, ordinary)
    vi.advanceTimersByTime(1000)
  })
  expect(ordinary).not.toHaveBeenCalled()
  expect(result.current.state).toBeUndefined()
  for (let i = 0; i < 4; i++) act(() => {
    result.current.body(1, ordinary)
    vi.advanceTimersByTime(550)
  })
  expect(line.mock.calls).toEqual([['curious', 1, undefined]])
  expect(ordinary).toHaveBeenCalledTimes(2)
  rerender({ ...props, busy: true })
  act(() => { result.current.feed('poke'); vi.advanceTimersByTime(20001) })
  rerender(props)
  expect(result.current.feedback).toBeUndefined()
  expect(result.current.state).toBeUndefined()
  act(() => { result.current.body(1, ordinary) })
  rerender({ ...props, allowed: false })
  rerender({ ...props, id: 'b' })
  act(() => { vi.advanceTimersByTime(1000) })
  expect(ordinary).toHaveBeenCalledTimes(2)
})

it('distinguishes a shake from jitter, a throw and a long quiet hold', () => {
  const drag = suspension(0)
  expect(drag(0).phase).toBe('lift')
  for (let t = 20; t < 300; t += 20) expect(drag(t, t % 40 ? 2 : -2).phase).not.toBe('shake')
  expect(drag(300, 1000)).toEqual({ phase: 'swing', tilt: -18 })
  expect(drag(350, 100).phase).toBe('swing')
  expect(drag(410, -100).phase).toBe('swing')
  expect(drag(480, 60).phase).toBe('shake')
  expect(Math.abs(drag(680).tilt)).toBeLessThan(4)
  expect(drag(3000)).toEqual({ phase: 'long', tilt: 0 })
  drag(3080, 40)
  drag(3150, -40)
  expect(drag(3230, 40).phase).toBe('shake')
  expect(drag(3700).phase).toBe('long')
})

it('retains the grip through one release and drops callbacks on a new capture or look', () => {
  vi.useFakeTimers()
  const point = { petId: 'a', member: 0, revision: 2, zone: 'head' as const, grip: { x: .25, y: .3 } }
  const first = new PointerEvent('pointermove', { pointerId: 5, buttons: 1 })
  const { result, rerender, unmount } = renderHook(({ id, drag, air }) => useLift(id, drag, air),
    { initialProps: { id: 'a', drag: true, air: false } })
  act(() => { result.current.start(point, first); vi.advanceTimersByTime(3100) })
  expect(result.current.pose).toMatchObject({ phase: 'long', grip: point.grip, round: 1 })
  act(() => result.current.release())
  rerender({ id: 'a', drag: false, air: true })
  expect(result.current.pose?.phase).toBe('release')
  rerender({ id: 'a', drag: true, air: false })
  act(() => result.current.start(point, first))
  expect(result.current.pose).toMatchObject({ phase: 'lift', round: 2 })
  rerender({ id: 'b', drag: true, air: false })
  act(() => { vi.advanceTimersByTime(3200) })
  expect(result.current.pose).toBeUndefined()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

function exact(comfort = 2) {
  const module = {...builtinPresets[0]!.module,
    behavior:{patience:7,anger:.85,cling:.35,calmMs:40_000,comfort}}
  return {module,state:initialState(module,'a')}
}

it.each([[.849,'angry'],[.85,'upset'],[.94749,'upset'],[.94751,'clingy']] as const)(
  '固定 7 次耐心、85%% 生气、余下 35%% 撒娇，单次抽样 %s', (draw, expected) => {
    const random = vi.fn(() => draw)
    const run = touchMemory(random)
    const mind = exact()
    const results = Array.from({length:30},(_,i) => run.feed(100*i,'poke','brave',mind)!)
    expect(results.slice(0,7).map(r => r.mood)).toEqual([undefined,'curious','curious','weary','weary','weary',expected])
    expect(results[29]).toMatchObject({locked:true,expires:40_600,mood:expected})
    expect(random).toHaveBeenCalledOnce()
  })

it('不恢复安抚缩短的终态期限，末尾 1.5 秒可立即收尾，下一轮独立', () => {
  const run = touchMemory(() => .5)
  const mind = exact(4)
  for (let i=1;i<=7;i++) run.feed(i*100,'poke','calm',mind)
  expect(run.feed(1000,'comfort','calm',mind)).toMatchObject({expires:9000,comfort:1})
  expect(run.feed(1200,'poke','calm',mind)).toMatchObject({expires:9000,comfort:0})
  expect(run.feed(7500,'comfort','calm',mind)).toMatchObject({mood:'soothed',count:0})
  expect(run.feed(7600,'poke','calm',mind)).toMatchObject({round:2,count:1})
})

it('跟随模式读取当前情绪与连戳速度，固定模式保留分布', () => {
  const dynamic = exact()
  const calm = touchSettings({...dynamic,module:{...dynamic.module,behavior:{}}},1)
  dynamic.state.emotion.anger = 90
  const upset = touchSettings({...dynamic,module:{...dynamic.module,behavior:{}}},8)
  expect(upset.anger).toBeGreaterThan(calm.anger)
  expect(upset.patience).toBeLessThan(calm.patience)
  expect(touchSettings(dynamic,8)).toMatchObject({patience:7,anger:.85,cling:.35})
})
