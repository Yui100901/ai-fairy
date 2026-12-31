// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { setFrame } from '../appearance/frame'
import type { Reading } from '../metrics/client'
import { NetworkStrip, rate, stripPosition } from './NetworkStrip'
import { readMask, useHitMap } from './hitMap'
import { interpolate, type Preview } from '../play/tossSimulation'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import plans from '../../tests/fixtures/toss-plans.json'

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

it('keeps original and copy masks unchanged at all native toss endpoints, with one subscription per original', async () => {
  vi.useFakeTimers()
  invoke.mockClear()
  const hosts = [0, 1].map(() => ({ setMask: vi.fn(async () => {}) } as unknown as Desktop))
  const failed = vi.fn()
  function Group({ host, enabled }: { host: Desktop; enabled: boolean }) {
    const root = useRef<HTMLElement>(null)
    useHitMap(host, root, 'three', false, failed)
    return <main ref={root}>
      {[0, 1, 2].map(member => <button data-member={member} key={member}><canvas /></button>)}
      {enabled && <NetworkStrip host={host} />}
    </main>
  }
  function Pair({ enabled }: { enabled: boolean }) {
    return <>{hosts.map((host, i) => <Group key={i} host={host} enabled={enabled} />)}</>
  }
  const ui = render(<Pair enabled={false} />)
  const roots = Array.from(ui.container.querySelectorAll('main'))
  const canvases: HTMLCanvasElement[] = []
  for (const root of roots) {
    Object.defineProperties(root, { clientWidth: { value: 1200 }, clientHeight: { value: 700 } })
    const group = Array.from(root.querySelectorAll('canvas'))
    canvases.push(group[0]!)
    group.forEach((canvas, index) => {
      setFrame(canvas, { aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 },
        alphaAt: () => 255, copyTo() {} })
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(200 * index, 100, 40, 40))
    })
  }
  const endpoints = plans.map(({ plan }) => interpolate(plan as Preview).at(-1)!)
  function masks() {
    return endpoints.map(({ x, y }, i) => {
      const actor = i % 2
      vi.mocked(canvases[actor]!.getBoundingClientRect).mockReturnValue(new DOMRect(550 + x, 600 - y, 100, 100))
      const rows = readMask(roots[actor]!)
      expect(rows.some(row => row.length > 0)).toBe(true)
      return rows
    })
  }
  const baseline = masks()
  for (const canvas of canvases) vi.mocked(canvas.getBoundingClientRect).mockReturnValue(new DOMRect(300, 200, 100, 100))
  await act(async () => vi.advanceTimersByTimeAsync(50))
  await act(async () => ui.rerender(<Pair enabled />))
  const watches = invoke.mock.calls.filter(([name]) => name === 'watch_metrics')
  expect(watches).toHaveLength(2)
  for (const [, params] of watches) {
    const { events } = params as { events: { send(values: Reading[]): void } }
    act(() => events.send([down(900000), { ...down(0), metric: 'upload' }]))
  }
  expect(ui.container.querySelectorAll('.network-strip:not([hidden])')).toHaveLength(2)
  expect(masks()).toEqual(baseline)
  expect(failed).not.toHaveBeenCalled()
  for (const host of hosts) expect(host.setMask).toHaveBeenCalledOnce()
  await act(async () => ui.rerender(<Pair enabled={false} />))
  expect(invoke.mock.calls.filter(([name]) => name === 'unwatch_metrics')).toHaveLength(2)
})

it.each(localDeadlineCases)('uses the first receipt for both displayed rates at %i ms', (delta, accepted) => {
  vi.useFakeTimers()
  invoke.mockClear()
  const { container } = render(<NetworkStrip host={{} as Desktop} />)
  const bar = container.querySelector('.network-strip')!
  const { events } = invoke.mock.calls[0]![1] as { events: { send(batch: Reading[]): void } }
  const sampledAt = Date.now() + delta, expiresAt = sampledAt + 3000
  const values: Reading[] = [{ ...down(0), sampledAt, expiresAt }, { ...down(12000), sampledAt, expiresAt, metric: 'upload' }]
  act(() => events.send(values))
  const label = accepted ? '↓ 0 B/s↑ 12.0 KB/s' : '↓ 时间异常↑ 时间异常'
  expect(bar.textContent).toBe(label)
  act(() => vi.advanceTimersByTime(50))
  act(() => events.send(values))
  expect(bar.textContent).toBe(label)
  act(() => vi.advanceTimersByTime(2950 + Math.min(delta, 0)))
  if (accepted) expect(bar.textContent).toBe('↓ 已过期↑ 已过期')
  act(() => events.send(values.map(item => ({ ...item, grantRevision: 4, status: 'disabled' }))))
  act(() => events.send(values))
  expect(bar.textContent).toBe('↓ 未开启↑ 未开启')
  expect(invoke).toHaveBeenCalledOnce()
})
