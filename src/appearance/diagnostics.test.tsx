// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { builtinAdapter } from './builtin'
import {
  animationClock, finishDiagnostics, frameSample, loading, readSamples, released,
  resourceSnapshot, startDiagnostics,
} from './diagnostics'
import { FrameMeter, useFrameMeter } from './frameMeter'
import { RenderSurface } from './RenderSurface'

vi.mock('./drawFairy', () => ({ drawFairy: vi.fn() }))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  finishDiagnostics()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('distinguishes first load, active frame intervals, hidden draws and duplicate clocks per target', () => {
  const a = document.createElement('canvas')
  const b = document.createElement('canvas')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const stop = animationClock(a)
  startDiagnostics()
  loading(a)
  vi.advanceTimersByTime(40)
  frameSample(a, true)
  frameSample(b, true)
  vi.advanceTimersByTime(60)
  frameSample(a, true)
  hidden.mockReturnValue(true)
  released(a)
  stop()
  frameSample(a, false)
  vi.advanceTimersByTime(800)
  frameSample(b, true)
  hidden.mockReturnValue(false)
  const first = animationClock(a)
  const second = animationClock(a)
  frameSample(a, true)
  vi.advanceTimersByTime(100)
  frameSample(a, true)
  first()
  first()
  second()
  const rows = finishDiagnostics()
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({
    elapsedMs: 1000, firstFrameMs: 40, frames: 4, fps: 4, meanIntervalMs: 80, maxIntervalMs: 100,
    hiddenFrames: 0, pauses: 1, releases: 1, peakClocks: 2, clocks: 0, animations: 0,
  })
  expect(rows[1]).toMatchObject({ frames: 2, hiddenFrames: 1, firstFrameMs: null, peakClocks: 0, contexts: null })
})

it('preserves null for missing counters and only exports numeric renderer totals after release', () => {
  const canvas = document.createElement('canvas')
  startDiagnostics()
  const counts = {
    scenes: 1, contexts: 1, animations: 3, clocks: 1, textures: 4, geometries: 2,
    estimatedBytes: 4096, cachedBytes: 128,
  }
  resourceSnapshot(canvas, counts)
  resourceSnapshot(canvas, {
    ...counts, scenes: 0, contexts: 0, animations: 0, clocks: 0, textures: 0,
    estimatedBytes: NaN, geometries: -1,
  })
  released(canvas)
  vi.advanceTimersByTime(20)
  const [sample] = finishDiagnostics()
  expect(sample).toMatchObject({
    textures: 0, contexts: 0, animations: 0, clocks: 0, peakClocks: 1, releases: 1,
    estimatedBytes: null, cachedBytes: 128, geometries: null, meanIntervalMs: null,
  })
  expect(readSamples([{ ...sample, name: 'private', modelPath: '/private' }])).toEqual([sample])
  expect(readSamples([{ ...sample, fps: 'private' }])).toBeUndefined()
  expect(readSamples([{ ...sample, frames: null }])).toBeUndefined()
})

it('counts an existing player, release and a new first frame without retaining canvases', () => {
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  const registry = { builtin: builtinAdapter }
  const scene = (pose: 'idle' | 'happy') => <div className="fairy-stage">
    <RenderSurface registry={registry} appearance="codex" purpose="desktop" target="main" size={100} pose={pose} />
    <canvas />
  </div>
  const view = render(scene('idle'))
  startDiagnostics()
  vi.advanceTimersByTime(100)
  view.rerender(scene('happy'))
  view.unmount()
  const rows = finishDiagnostics()
  expect(rows[0]).toMatchObject({ frames: 2, releases: 2, clocks: 0, peakClocks: 1, firstFrameMs: 0 })
  expect(rows[1]).toMatchObject({ frames: 0, firstFrameMs: null, clocks: 0, fps: 0 })
  expect(vi.getTimerCount()).toBe(0)
})

it('requires manual start, exports only anonymous measurements, reports missing windows and cancels on close', () => {
  const ports = new Set<Port>()
  const messages: unknown[] = []
  class Port {
    onmessage?: (event: { data: unknown }) => void
    constructor() { ports.add(this) }
    close() { ports.delete(this) }
    postMessage(data: unknown) {
      messages.push(data)
      for (const peer of ports) if (peer !== this) peer.onmessage?.({ data })
    }
  }
  vi.stubGlobal('BroadcastChannel', Port)
  function Floating() { useFrameMeter('codex'); return null }
  render(<><Floating/><FrameMeter pets={defaults().pets} open={['codex', 'antigravity']}/></>)
  const details = screen.getByText('绘制计数').closest('details')!
  details.open = true
  act(() => { vi.advanceTimersByTime(0) })
  const canvas = document.createElement('canvas')
  frameSample(canvas, true)
  expect(finishDiagnostics()).toEqual([])
  fireEvent.click(screen.getByText('开始本地渲染诊断'))
  const sent = messages.length
  loading(canvas)
  vi.advanceTimersByTime(50)
  frameSample(canvas, true)
  vi.advanceTimersByTime(50)
  expect(messages).toHaveLength(sent)
  fireEvent.click(screen.getByText('结束诊断并查看结果'))
  const output = (screen.getByLabelText('匿名渲染诊断 JSON') as HTMLTextAreaElement).value
  expect(JSON.parse(output)).toEqual({
    version: 1, missingWindows: 1, targets: [{
      target: 1, elapsedMs: 100, frames: 1, fps: 10, firstFrameMs: 50,
      meanIntervalMs: null, maxIntervalMs: null, releases: 0, pauses: 0, hiddenFrames: 0,
      animations: 0, clocks: 0, peakClocks: 0, scenes: null, contexts: null,
      textures: null, geometries: null, estimatedBytes: null, cachedBytes: null,
    }],
  })
  expect(output).not.toMatch(/codex|antigravity|小白|token|path/i)
  fireEvent.click(screen.getByText('开始本地渲染诊断'))
  frameSample(canvas, true)
  details.open = false
  fireEvent(details, new Event('toggle'))
  vi.advanceTimersByTime(100)
  expect(finishDiagnostics()).toEqual([])
  expect(ports.size).toBe(1)
  details.open = true
  act(() => { vi.advanceTimersByTime(0) })
  fireEvent.click(screen.getByText('开始本地渲染诊断'))
  frameSample(canvas, true)
  act(() => { vi.advanceTimersByTime(10 * 60_000) })
  expect(screen.getByText(/诊断已超时/)).toBeTruthy()
  expect(finishDiagnostics()).toEqual([])
  expect(ports.size).toBe(2)
  expect(vi.getTimerCount()).toBe(0)
})
