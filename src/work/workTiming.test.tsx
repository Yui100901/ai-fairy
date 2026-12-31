// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { performance } from 'node:perf_hooks'
import { memoryUsage } from 'node:process'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkApi, Update } from './client'
import { useSubscription } from './subscription'

const noop = () => {}
const register = () => noop

function Panel({ api, index }: { api: WorkApi; index: number }) {
  const { count, phase } = useSubscription({
    api, enabled: true, pet: { id: 'test-' + index, runtime: 'codex', generation: 1 },
    change: noop, register, failed: noop,
  })
  return <output>{phase ?? 'idle'} {count}</output>
}

afterEach(() => { cleanup(); vi.useRealTimers() })

// Sample outside the timed region. The peak includes jsdom, React, mocks
// and runner allocations in the same worker, not native or GPU resources.
function heapSampler() {
  let baseline = 0
  let peak = 0
  return {
    begin() {
      if (!process.env.MEASURE_WORK_UI) return
      globalThis.gc?.()
      baseline = memoryUsage().heapUsed
    },
    record() {
      if (process.env.MEASURE_WORK_UI) peak = Math.max(peak, memoryUsage().heapUsed - baseline)
    },
    get peakHeapBytes() { return peak },
  }
}

const t = 1_800_000_000_000
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
function packet(version: number, count: number, complete = false): Update {
  const busy = count - Number(complete)
  const at = t + 61000 + version
  return { version, closed: false, phases: [], snapshot: {
    active: busy, tier: Math.min(busy, 3), phase: busy ? 'busy' : undefined,
    updated: count ? at : undefined, expires: count ? at + (complete ? 4500 : 60000) : undefined,
    counts: { busy, thinking: 0, waiting: 0, done: Number(complete), failed: 0 },
    results: { done: Number(complete), failed: 0 },
  } }
}

it.each([1, 3])('keeps %i sources idle past a minute with no polling and renders a two-batch burst', async n => {
  vi.useFakeTimers()
  vi.setSystemTime(t)
  const sinks: ((update: Update) => void)[] = []
  const api: WorkApi = {
    open: vi.fn(async ({ petId }) => ({ code: 'synthetic', lease: petId })),
    watch: vi.fn(async (_, __, receive) => { sinks.push(receive); receive(packet(1, 0)) }),
    unwatch: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }
  const page = render(<>{Array.from({ length: n }, (_, i) => <Panel key={i} api={api} index={i} />)}</>)
  await act(async () => vi.advanceTimersByTimeAsync(61000))
  expect(api.open).toHaveBeenCalledTimes(n)
  expect(api.watch).toHaveBeenCalledTimes(n)
  expect(api.unwatch).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  const panels = page.container.querySelectorAll('output')
  const burst = [packet(2, 64), packet(3, 64, true)]
  const events = Array.from({ length: 65 }, (_, i) => ({
    task: i % 64 + 1, at: t + 61000 + i, kind: i === 64 ? 'done' : 'busy', proof: 'work-1-' + (i + 1),
  }))
  burst[0]!.phases = events.slice(0, 64).map(row => ({ stage: 'busy', proof: row.proof }))
  burst[1]!.phases = [{ stage: 'done', proof: events[64]!.proof }]
  for (const update of burst) act(() => sinks.forEach(push => push(update)))
  for (const panel of panels) expect(panel.textContent).toBe('busy 63')
  // Measure the real hook and DOM commit, excluding native scan, IPC and GPU.
  const times = []
  const heap = heapSampler()
  for (let i = 0; i < 110; i++) {
    if (i === 10) heap.begin()
    const count = 1 + i % 3
    const update = packet(i + 4, count)
    const start = performance.now()
    act(() => sinks.forEach(push => push(update)))
    const text = panels[n - 1]!.textContent
    const elapsed = performance.now() - start
    if (i >= 10) {
      times.push(elapsed)
      heap.record()
    }
    expect(text).toBe('busy ' + count)
  }
  times.sort((a,b) => a-b)
  const start = performance.now()
  page.unmount()
  await Promise.resolve()
  await Promise.resolve()
  const release = performance.now() - start
  expect(api.close).toHaveBeenCalledTimes(n)
  expect(api.unwatch).toHaveBeenCalledTimes(n)
  if (process.env.MEASURE_WORK_UI) console.log(JSON.stringify({
    n, p50: times[49], p95: times[94], max: times[99], peakHeapBytes: heap.peakHeapBytes, release,
    oldBurst: n * (bytes(events.slice(0, 64)) + bytes(events.slice(64))),
    burst: n * (bytes(burst[0]) + bytes(burst[1])),
    initial: n * bytes(packet(1, 0)),
  }))
})

// Opt-in only. The historical source may be absent from shallow CI clones.
it.runIf(!!process.env.MEASURE_WORK_UI)('replays the same active counts through the previous polling hook', async () => {
  const { execFileSync } = await import('node:child_process')
  const { default: ts } = await import('typescript')
  const dependencies: Record<string, unknown> = { react: await import('react'), './model': await import('./model'),
    './visual': await import('./visual'), '../runtime/signals': await import('../runtime/signals') }
  const baseline = execFileSync('git', ['show', 'fac1559:src/work/subscription.ts'], { encoding: 'utf8' })
  const code = ts.transpileModule(baseline, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText
  const functions: Record<string, typeof useSubscription> = {}
  new Function('exports', 'require', code)(functions, (key: string) => dependencies[key])
  const usePrevious = functions.useSubscription!
  vi.useFakeTimers()
  for (const n of [1, 3]) {
    vi.setSystemTime(t)
    let rows: { at: number; kind: string; task: number }[] = []
    const code = 'x'.repeat(22)
    let start = 0
    const transport = {
      open: async () => code,
      poll: vi.fn(async () => {
        if (!start) start = performance.now()
        return rows
      }),
      close: vi.fn(async () => {}),
    }
    function Old({ index }: { index: number }) {
      const { count, phase } = usePrevious({
        api: transport as unknown as WorkApi, pet: { id: 'test-' + index, runtime: 'codex', generation: 1 },
        enabled: true, change: noop, failed: noop, register,
      })
      return <output>{phase ?? 'idle'} {count}</output>
    }
    const page = render(<>{Array.from({ length: n }, (_, i) => <Old key={i} index={i} />)}</>)
    const outputs = page.container.querySelectorAll('output')
    await act(async () => {})
    transport.poll.mockClear()
    await act(async () => vi.advanceTimersByTimeAsync(61000))
    const queries = transport.poll.mock.calls.length
    expect(queries).toBe(n * 61)
    const times = []
    const heap = heapSampler()
    for (let i = 0; i < 110; i++) {
      if (i === 10) heap.begin()
      const count = i % 3 + 1
      const at = Date.now()
      rows = [1, 2, 3].flatMap(task => task <= count
        ? [{ task, at, kind: 'begin' }, { task, at: at + 1, kind: 'busy' }] : [{ task, at, kind: 'end' }])
      start = 0
      await act(async () => vi.advanceTimersByTimeAsync(1000))
      const text = outputs[n - 1]!.textContent
      if (i >= 10) {
        times.push(performance.now() - start)
        heap.record()
      }
      expect(text).toBe('busy ' + count)
    }
    times.sort((a,b) => a-b)
    start = performance.now()
    page.unmount()
    await Promise.resolve()
    await Promise.resolve()
    const release = performance.now() - start
    expect(transport.close).toHaveBeenCalledTimes(n)
    console.log(JSON.stringify({ baseline: n, p50: times[49], p95: times[94], max: times[99], peakHeapBytes: heap.peakHeapBytes, release,
      queries, idleBytes: queries * (bytes({ code }) + bytes([])) }))
  }
})
