// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { useGroupActivity } from './groupActivity'
import { alignNest, napFrame, napStage } from './nap'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function cast(free = true) {
  const hook = renderHook((key: string) => useGroupActivity(3, free, key), { initialProps: 'first' })
  const actor = (id: number) => hook.result.current.plays[id]!
  const stage = (id: number) => actor(id).nap?.stage
  const sleep = (id: number) => act(() => hook.result.current.play('sleep', id))
  const wake = (id: number) => act(() => hook.result.current.wake(id))
  const paint = (id: number) => act(() => hook.result.current.painted(actor(id).turn, stage(id)!))
  return { hook, actor, stage, sleep, wake, paint }
}

it.each([0, 1, 2])('allows member %i to wake once at entry, during deep sleep and during rise', id => {
  const { hook, actor, stage, sleep, wake, paint } = cast()
  for (const point of ['sleep-enter', 'sleep-deep', 'sleep-rise']) {
    sleep(id)
    const turn = actor(id).turn
    if (point !== 'sleep-enter') {
      paint(id)
      advance(500)
      expect(stage(id)).toBe('sleep-deep')
      expect(hook.result.current.sleepEvent).toBeUndefined()
      paint(id)
      expect(hook.result.current.sleepEvent).toEqual(id === 0 ? { stage: 'sleep-deep', round: turn } : undefined)
      advance(500_000)
    }
    wake(id)
    expect(stage(id)).toBe('sleep-call')
    paint(id)
    advance(400)
    if (point === 'sleep-rise') { wake(id); wake(id) }
    expect(stage(id)).toBe('sleep-rise')
    expect(actor(id).turn).toBe(turn)
    paint(id)
    advance(600)
    expect(stage(id)).toBe('return')
    paint(id)
    expect(actor(id).kind).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  }
})

it('retires each free member only on its own final and idle receipts, including a late last member', () => {
  const { actor, stage, sleep, wake, paint, hook } = cast()
  for (const id of [0, 1, 2]) { sleep(id); advance(50); wake(id); paint(id) }
  advance(300); advance(50); advance(50)
  for (const id of [0, 1]) paint(id)
  advance(500); advance(50); advance(50)
  for (const id of [0, 1]) paint(id)
  expect([0, 1, 2].map(i => actor(i).kind)).toEqual(['idle', 'idle', 'sleep'])
  advance(800)
  expect(stage(2)).toBe('sleep-rise')
  paint(2)
  advance(0)
  expect(stage(2)).toBe('return')
  const stale = actor(2).turn
  paint(2)
  expect(hook.result.current.kind).toBe('idle')
  sleep(2)
  act(() => hook.result.current.painted(stale, 'return'))
  expect(stage(2)).toBe('sleep-enter')
  act(() => hook.result.current.play('drag'))
  expect([0, 1, 2].map(stage)).toEqual([undefined, undefined, undefined])
  sleep(2)
  hook.rerender('new visual')
  expect(vi.getTimerCount()).toBe(0)
})

it('uses one shared round and a bounded missing-frame fallback on synchronized groups', () => {
  const { actor, sleep, wake, hook, stage } = cast(false)
  sleep(1)
  expect(new Set([0, 1, 2].map(i => actor(i).turn)).size).toBe(1)
  wake(2)
  advance(1300)
  expect(stage(0)).toBe('sleep-rise')
  advance(1500)
  expect(stage(1)).toBe('return')
  advance(900)
  expect(hook.result.current.kind).toBe('idle')
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores stale, temporary and nonterminal frames and positions the nest by the visible foot', () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const nest = document.createElement('span')
  const done = vi.fn()
  const { paint, action } = napFrame(napStage('sleep-rise', Date.now()).nap, 7, true, done)
  const frame: RenderFrame = {
    aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, alphaAt: () => 255,
    regions: [], copyTo: () => {}, mask: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }),
    interaction: { request: action, selected: action, final: true, media: 'strip',
      markers: [{ id: 'foot', x: .55, y: .85, atMs: 0 }] },
  }
  for (const old of [{ ...frame, placeholder: true }, { ...frame, interaction: { ...frame.interaction!, final: false } },
    { ...frame, interaction: { ...frame.interaction!, request: 'interaction:sleep-call' } }]) {
    setFrame(canvas, old)
    paint(canvas)
  }
  expect(done).not.toHaveBeenCalled()
  setFrame(canvas, frame)
  paint(canvas)
  expect(done).toHaveBeenCalledWith(7, 'sleep-rise')
  alignNest(canvas, nest)
  expect(parseFloat(nest.style.left)).toBeCloseTo(55)
  expect(nest.style.top).toBe('85%')
  canvas.remove()
})
