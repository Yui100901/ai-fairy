// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePetViewport } from './viewport'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function monitor() {
  vi.useFakeTimers()
  vi.stubGlobal('innerWidth', 352)
  vi.stubGlobal('innerHeight', 364)
  vi.stubGlobal('devicePixelRatio', 1)
  let changed!: () => void, ready!: () => void
  const stop = vi.fn()
  const watch = vi.fn((next: () => void) => {
    changed = next
    return new Promise<() => void>(done => { ready = () => done(stop) })
  })
  const rendered = vi.fn()
  const hook = renderHook(() => {
    rendered(window.devicePixelRatio)
    return usePetViewport(watch)
  })
  return {
    ...hook, watch, stop, rendered, signal: () => changed(),
    ready: () => act(async () => { ready(); await Promise.resolve() }),
    paint: () => act(async () => { await vi.advanceTimersByTimeAsync(32) }),
  }
}

it('refreshes an unchanged CSS viewport once per device scale change and skips duplicate signals', async () => {
  const active = monitor()
  try {
    await active.ready()
    const initial = active.result.current
    active.signal()
    active.signal()
    vi.stubGlobal('devicePixelRatio', 2)
    await active.paint()
    expect(active.result.current).toEqual([352, 364])
    expect(active.result.current).not.toBe(initial)
    active.signal()
    await active.paint()
    expect(active.rendered.mock.calls).toEqual([[1], [2]])
    vi.stubGlobal('devicePixelRatio', 1)
    active.signal()
    vi.stubGlobal('innerWidth', 400)
    act(() => { window.dispatchEvent(new Event('resize')) })
    await active.paint()
    expect(active.result.current).toEqual([400, 364])
    expect(active.rendered.mock.calls).toEqual([[1], [2], [1]])
    expect(active.watch).toHaveBeenCalledOnce()
  } finally {
    active.unmount()
  }
  expect(active.stop).toHaveBeenCalledOnce()
})

it('catches a scale change during registration and cancels a pending wake on unmount', async () => {
  const active = monitor()
  vi.stubGlobal('devicePixelRatio', 2)
  await active.ready()
  await active.paint()
  expect(active.rendered.mock.calls).toEqual([[1], [2]])
  active.signal()
  active.unmount()
  active.signal()
  expect(active.stop).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('immediately releases a listener that resolves after its window was replaced', async () => {
  const active = monitor()
  active.unmount()
  vi.stubGlobal('devicePixelRatio', 2)
  await active.ready()
  active.signal()
  expect(active.stop).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps ordinary resize working when the platform listener is unavailable', async () => {
  const watch = vi.fn(async () => { throw Error('unavailable') })
  const app = renderHook(() => usePetViewport(watch))
  try {
    vi.stubGlobal('innerWidth', 300)
    vi.stubGlobal('innerHeight', 350)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(app.result.current).toEqual([300, 350])
    expect(watch).toHaveBeenCalledOnce()
  } finally {
    app.unmount()
  }
})
