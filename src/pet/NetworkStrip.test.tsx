// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { setFrame } from '../appearance/frame'
import type { Reading } from '../metrics/client'
import { NetworkStrip, rate, stripPosition } from './NetworkStrip'
import { useHitMap } from './hitMap'

const invoke = vi.hoisted(() => vi.fn(async (_name: string, _params: unknown) => 42))
vi.mock('@tauri-apps/api/core', () => ({
  invoke, isTauri: () => true,
  Channel: class { constructor(public send: (batch: Reading[]) => void) {} },
}))

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const down = (value: number): Reading => ({
  value, metric: 'download', status: 'ready', unit: 'B/s', scope: 'machine',
  sampledAt: Date.now(), expiresAt: Date.now() + 3000,
})

it('uses decimal rates and never rounds a live trickle or unavailable counter to zero', () => {
  expect([0, .1, 999, 1000, 32100, 999999, 1.25e6].map(v => rate(down(v))))
    .toEqual(['0 B/s', '<1 B/s', '999 B/s', '1.0 KB/s', '32.1 KB/s', '1.0 MB/s', '1.3 MB/s'])
  for (const status of ['warming', 'offline', 'expired', 'missing', 'denied', 'disabled'] as const) {
    expect(rate({ ...down(0), status })).not.toContain('0')
  }
})

it.each([1, 1.5, 2])('uses CSS edges at %sx and gives priority to occupied rows, quota and messages', scale => {
  const view = new DOMRect(0, 0, 240, 150)
  const rows = Array.from({ length: 150 }, (_, y) => y < 30 ? [] : [90, 150])
  const body = new DOMRect(.5 / scale, 0, 200, 150)
  expect(stripPosition(rows, body, view, [])).toEqual({ left: 42, top: 12, stacked: false })
  const speech = new DOMRect(0, 0, 240, 28)
  const quota = new DOMRect(0, 118, 240, 32)
  expect(stripPosition(rows, body, view, [speech, quota])?.left).toBe(152)
  expect(stripPosition(rows, body, new DOMRect(0, 28, 180, 122), [quota])?.left).toBe(10)
  expect(stripPosition(rows, body, new DOMRect(60, 28, 120, 122), [quota])).toBeUndefined()
  expect(stripPosition(rows, body, view, [])?.stacked).toBe(false)
})

it('reuses the actual mask, consumes two directions with one watch and no further IPC, and cleans up', async () => {
  vi.useFakeTimers()
  const write = vi.fn(async () => {})
  const stop = vi.fn()
  const host = { setMask: write, watchMove: async () => stop } as unknown as Desktop
  const fail = vi.fn()
  function View() {
    const root = useRef<HTMLElement>(null)
    useHitMap(host, root, 'one', false, fail)
    return <main ref={root}><button data-member="0"><canvas /></button><NetworkStrip host={host} /></main>
  }
  const { container, unmount } = render(<View />)
  const root = container.querySelector('main')!
  const bar = root.querySelector<HTMLElement>('.network-strip')!
  const canvas = root.querySelector('canvas')!
  Object.defineProperties(root, { clientWidth: { value: 176 }, clientHeight: { value: 200 } })
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(6, 20, 164, 164))
  const mask = vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 255]), width: 1, height: 1 }))
  setFrame(canvas, { aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 }, alphaAt: () => 255, mask, copyTo() {} })
  await act(async () => vi.advanceTimersByTimeAsync(50))
  expect(bar.hidden).toBe(false)
  expect(bar.tabIndex).toBe(-1)
  const watch = invoke.mock.calls[0]![1] as { metrics: string[]; events: { send(values: Reading[]): void } }
  expect(watch.metrics).toEqual(['download', 'upload'])
  act(() => watch.events.send([down(0), { ...down(12000), metric: 'upload' }]))
  expect(bar.textContent).toBe('↓ 0 B/s↑ 12.0 KB/s')
  act(() => watch.events.send([{ ...down(0), status: 'offline' }]))
  expect(bar.textContent).toBe('↓ 离线↑ 12.0 KB/s')
  await act(async () => vi.advanceTimersByTimeAsync(3001))
  expect(bar.textContent).toContain('↑ 已过期')
  act(() => watch.events.send([down(2e6)]))
  expect(bar.textContent).toContain('↓ 2.0 MB/s')
  act(() => watch.events.send([{ ...down(0), status: 'disabled' }]))
  expect(bar.textContent).toContain('↓ 未开启')
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(mask).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledTimes(1)
  unmount()
  expect(stop).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenLastCalledWith('unwatch_metrics', { watchId: 42 })
})
