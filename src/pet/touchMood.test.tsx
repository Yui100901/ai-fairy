// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTouchMood } from './touchMood'
import { suspension, useLift } from './lift'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('rejects chat, busy and stale touches and never replays a missed phase', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const line = vi.fn(), ordinary = vi.fn()
  const reply = (count:number,mood?:string,announce=false)=>({count,quick:count,round:1,mood,announce,remainingMs:20_000})
  const send=vi.fn().mockResolvedValueOnce(reply(1)).mockResolvedValueOnce(reply(2))
    .mockResolvedValueOnce(reply(3,'curious',true)).mockResolvedValueOnce(reply(4,'curious'))
  const props = { id: 'a', allowed: true, busy: false }
  const { result, rerender } = renderHook(({ id, allowed, busy }) =>
    useTouchMood(id,allowed,busy,line,send), { initialProps: props })
  act(() => {
    result.current.body(1, ordinary)
    vi.advanceTimersByTime(250)
    result.current.body(2, ordinary)
    vi.advanceTimersByTime(1000)
  })
  expect(ordinary).not.toHaveBeenCalled()
  expect(result.current.state).toBeUndefined()
  for (let i = 0; i < 4; i++) await act(async () => {
    result.current.body(1, ordinary)
    vi.advanceTimersByTime(550)
  })
  expect(send.mock.calls).toEqual(Array(4).fill(['poke']))
  expect(line.mock.calls).toEqual([['curious', 1, undefined]])
  expect(ordinary).toHaveBeenCalledTimes(2)
  rerender({ ...props, busy: true })
  act(() => { result.current.feed('poke'); vi.advanceTimersByTime(20001) })
  expect(send).toHaveBeenCalledTimes(4)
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
