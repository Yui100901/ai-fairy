// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { useReactionDisplay } from '../pet/reactions'
import { useWork } from './WorkPanel'
import { useSubscription } from './subscription'
import { subscribe, type WorkApi, type Update } from './client'
import type { WorkSnapshot } from './model'

const pet = defaults().pets[0]!
const binding = { petId: pet.id, runtime: 'codex' as const, generation: 1 }
const t = 1_800_000_000_000
const idle: WorkSnapshot = {
  active: 0, tier: 0,
  counts: { busy: 0, thinking: 0, waiting: 0, done: 0, failed: 0 },
  results: { done: 0, failed: 0 },
}
const blank = { version: 1, snapshot: idle, phases: [] }
function source() {
  const streams: ((msg: Update) => void)[] = []
  const api: WorkApi = {
    open: vi.fn(async () => ({ code: 'synthetic-code', lease: 'session' })),
    watch: vi.fn(async (_id, _consumer, receive) => { streams.push(receive) }),
    unwatch: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }
  return { api, streams }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(t) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('drops duplicate deliveries, resubscribes on gaps, and never replays terminal opportunities or phase proofs', async () => {
  const { api, streams } = source()
  const failed = vi.fn(), change = vi.fn(), observe = vi.fn(), register = vi.fn()
  const phaseEvent = vi.fn(async () => undefined)
  const view = renderHook(() => useSubscription({ api, pet, failed, change, register, phaseEvent, observe, enabled: true }))
  await act(async () => {})
  const terminal: Update = {
    version: 2, snapshot: { ...idle, phase: 'done', updated: t, expires: t + 4500,
      counts: { ...idle.counts, done: 1 }, results: { done: 1, failed: 0 } },
    resultAt: t, phases: [{ stage: 'done', proof: 'work-1-1' }],
  }
  const old = streams[0]!
  act(() => { old(blank); old(terminal); old(terminal) })
  expect(phaseEvent).toHaveBeenCalledExactlyOnceWith('done', 'work-1-1', false)
  expect(change.mock.calls.filter(([, , invite]) => invite)).toHaveLength(1)
  act(() => { old({ ...terminal, version: 4 }); old({ ...terminal, version: 3 }) })
  expect(api.watch).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.watch).mock.calls[0]![1]).toBe(vi.mocked(api.watch).mock.calls[1]![1])
  const fresh = streams[1]!
  act(() => { fresh({ ...terminal, version: 4 }); old({ ...blank, version: 5, closed: true }) })
  expect(phaseEvent).toHaveBeenCalledOnce()
  expect(change.mock.calls.filter(([, , invite]) => invite)).toHaveLength(1)
  expect(view.result.current.phase).toBe('done')
  expect(failed).not.toHaveBeenCalled()
  expect(JSON.stringify(observe.mock.calls)).not.toMatch(/work-1-1|synthetic-code|session|task/)
  act(() => fresh({ ...blank, version: 5 }))
  expect(view.result.current.phase).toBeUndefined()
  view.unmount()
  await act(async () => {})
  expect(api.unwatch).toHaveBeenCalledOnce()
  expect(api.close).toHaveBeenCalledExactlyOnceWith('session')
  expect(register).not.toHaveBeenCalled()
})

it('commits a 60 ms native start/end pulse before idle so the floating window sees both edges, with no result invitation', async () => {
  const { api, streams } = source()
  const events: string[] = []
  class Bus {
    constructor(readonly name: string) {}
    postMessage(data: { action: string }) {
      if (this.name.includes('reactions')) events.push(data.action)
    }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  const failed = vi.fn(), phaseEvent = vi.fn(async () => undefined), clear = vi.fn()
  const view = renderHook(() => {
    const work = useWork()
    useSubscription({ api, pet, failed, phaseEvent, enabled: true, change: work.change, register: work.demo.register })
    useReactionDisplay(pet, work.effects[pet.id], true, clear)
    return work.effects[pet.id]
  })
  await act(async () => {})
  act(() => streams[0]!(blank))
  await act(async () => vi.advanceTimersByTimeAsync(60))
  const pair: Update = { version: 2, snapshot: { ...idle, updated: t + 60 },
    pulse: 'thinking', phases: [{ stage: 'thinking', proof: 'work-42-1' }] }
  act(() => { streams[0]!(pair); streams[0]!(pair) })
  expect(events).toEqual(['work-thinking', 'clear'])
  expect(phaseEvent).toHaveBeenCalledExactlyOnceWith('thinking', 'work-42-1', false)
  expect(view.result.current).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('closes a failed watch once, rejects delayed callbacks, and ignores a foreign generation after shutdown', async () => {
  const { api } = source()
  const listener = { opened: vi.fn(), receive: vi.fn(), failed: vi.fn() }
  let late!: (update: Update) => void
  vi.mocked(api.watch).mockImplementationOnce(async (_, __, receive) => {
    late = receive
    throw Error('synthetic failure')
  })
  const release = subscribe(api, binding, listener)
  await vi.advanceTimersByTimeAsync(0)
  release()
  late(blank)
  expect(listener.failed).toHaveBeenCalledOnce()
  expect(listener.receive).not.toHaveBeenCalled()
  expect(api.unwatch).toHaveBeenCalledOnce()
  expect(api.close).toHaveBeenCalledOnce()
})

it('resyncs a buffered expired frame once and never replays an old or hidden pulse', async () => {
  const { api, streams } = source()
  const failed = vi.fn(), change = vi.fn(), register = vi.fn()
  const view = renderHook(() => useSubscription({ api, pet, failed, change, register, enabled: true }))
  await act(async () => {})
  const expired: Update = { version: 2, phases: [],
    snapshot: { ...idle, phase: 'done', updated: t - 5000, expires: t - 500 }, resultAt: t - 5000 }
  act(() => { streams[0]!(blank); streams[0]!(expired) })
  act(() => streams[1]!(expired))
  expect(api.watch).toHaveBeenCalledTimes(2)
  expect(view.result.current.phase).toBeUndefined()
  change.mockClear()
  act(() => streams[1]!({ version: 3, phases: [], snapshot: { ...idle, updated: t - 3000 }, pulse: 'busy' }))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  act(() => streams[1]!({ version: 4, phases: [], snapshot: { ...idle, updated: t }, pulse: 'busy' }))
  hidden.mockRestore()
  expect(change.mock.calls.every(([, stage]) => !stage)).toBe(true)
  expect(failed).not.toHaveBeenCalled()
})

it('retires a house lease on pagehide without waiting for the discarded unwatch acknowledgement', async () => {
  const { api, streams } = source()
  const failed = vi.fn(), change = vi.fn(), register = vi.fn()
  vi.mocked(api.unwatch).mockImplementationOnce(() => new Promise<void>(() => {}))
  const ui = renderHook(() => useSubscription({ api, pet, failed, change, register, enabled: true }))
  await act(async () => {})
  act(() => streams[0]!(blank))
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  expect(api.unwatch).toHaveBeenCalledOnce()
  expect(api.close).toHaveBeenCalledExactlyOnceWith('session')
  change.mockClear()
  act(() => streams[0]!({ ...blank, version: 2, snapshot: { ...idle, phase: 'waiting', active: 1 } }))
  expect(change).not.toHaveBeenCalled()
  ui.unmount()
  expect(api.close).toHaveBeenCalledOnce()
})

it('closes an in-flight house grant immediately but waits for registration before removing a view', async () => {
  const { api } = source()
  let finish!: () => void
  vi.mocked(api.watch).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const listener = { opened: vi.fn(), receive: vi.fn(), failed: vi.fn() }
  const stop = subscribe(api, binding, listener)
  await vi.advanceTimersByTimeAsync(0)
  stop()
  expect(api.close).toHaveBeenCalledExactlyOnceWith('session')
  expect(api.unwatch).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(api.unwatch).toHaveBeenCalledOnce()
  expect(api.close).toHaveBeenCalledOnce()
})

it('clears the floating work pose on navigation even if React cannot commit a final render', () => {
  const events: string[] = []
  vi.stubGlobal('BroadcastChannel', class {
    constructor(readonly name: string) {}
    postMessage(data: { action: string }) {
      if (this.name.includes('reactions')) events.push(data.action)
    }
    close() {}
  })
  const ui = renderHook(() => useReactionDisplay(pet, { action: 'work-waiting' }, true, vi.fn()))
  expect(events).toEqual(['work-waiting'])
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  expect(events).toEqual(['work-waiting', 'clear'])
  ui.unmount()
  expect(events).toEqual(['work-waiting', 'clear'])
})
