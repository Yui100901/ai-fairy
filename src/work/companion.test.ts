// @vitest-environment jsdom
import { act, renderHook, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useCompanion } from './companion'
import { standard } from '../social/model'

function setup() {
  vi.useFakeTimers()
  const opts: Parameters<typeof useCompanion>[0] = {
    life: { storage: true, pairs: [], config: {
      revision: 0, mode: 'daily', memory: false, pauseUntil: 0, reduced: false, experimental: false,
      pets: {}, abilities: {}, exclusions: [],
    } },
    muted: false, open: ['a','b','c'], occupied: [], effects: {},
  }
  return opts
}
afterEach(() => { cleanup(); vi.useRealTimers() })
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

it.each(['work-done', 'work-failed'] as const)('responds once to %s and never replays it after a pause', action => {
  const opts = setup()
  opts.effects = { a: { action, invite: true } }
  opts.occupied = ['b']
  const { result, rerender } = renderHook(useCompanion, { initialProps: opts })
  expect(result.current).toBeUndefined()
  tick(650)
  expect(result.current).toEqual({ id: 'c', effect: { action: action === 'work-done' ? 'buddy-cheer' : 'buddy-comfort' } })
  rerender({ ...opts, muted: true })
  expect(result.current).toBeUndefined()
  tick(91_000)
  rerender(opts)
  tick(700)
  expect(result.current).toBeUndefined()
})

it('never invites for a non-terminal phase or replays the same result after remount', () => {
  const opts = setup()
  opts.effects = { a: { action: 'work-waiting', invite: true } }
  const first = renderHook(useCompanion, { initialProps: opts })
  tick(700)
  expect(first.result.current).toBeUndefined()
  const terminal = { ...opts, effects: { a: { action: 'work-done' as const, invite: true } } }
  first.rerender(terminal)
  tick(700)
  expect(first.result.current?.id).toBe('b')
  first.unmount()
  const second = renderHook(useCompanion, { initialProps: terminal })
  tick(700)
  expect(second.result.current).toBeUndefined()
})

it('does not deliver a delayed answer after its wall-clock deadline', () => {
  const opts = setup()
  opts.effects = { a: { action: 'work-done', invite: true } }
  const { result } = renderHook(useCompanion, { initialProps: opts })
  vi.setSystemTime(Date.now() + 2500)
  tick(650)
  expect(result.current).toBeUndefined()
})

it('skips paused, busy and non-responding partners and cancels a withdrawn result', () => {
  const opts = setup()
  opts.effects = { a: { action: 'work-done', invite: true } }
  opts.life!.config.pets.b = { ...standard, respond: false }
  opts.life!.pairs = [{ a: 'c', b: 'a', score: 1, paused: true, recent: [] }]
  const { result, rerender } = renderHook(useCompanion, { initialProps: opts })
  tick(700)
  expect(result.current).toBeUndefined()
  opts.life!.pairs = []
  rerender({ ...opts })
  tick(700)
  expect(result.current).toBeUndefined()
  rerender({ ...opts, effects: { a: { action: 'work-failed', invite: true } } })
  tick(400)
  rerender({ ...opts, effects: {} })
  tick(700)
  expect(result.current).toBeUndefined()
})
