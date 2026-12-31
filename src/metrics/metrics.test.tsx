// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { currentValue, useMetrics, type Metric, type Reading } from './client'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import { MetricSettings } from './Settings'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({
  invoke, isTauri: () => true,
  Channel: class { constructor(public send: (batch: Reading[]) => void) {} },
}))

const initial = { revision: 0, network: false, cpu: false, memory: false, volume: null }
const watches = () => invoke.mock.calls.filter(([name]) => name === 'watch_metrics')
const push = (watch: number, ...data: Reading[]) => act(() => {
  watches()[watch]![1].events.send(data)
})
const rate = (value: number): Reading => ({
  scope: 'machine', unit: 'B/s', value, status: 'ready',
  metric: 'download', sampledAt: Date.now(), expiresAt: Date.now() + 3000,
})

beforeEach(() => {
  invoke.mockReset().mockImplementation(async (name: string, args) => {
    if (name === 'set_metric_permissions') return { ...args.permissions, revision: args.permissions.revision + 1 }
    if (name === 'metric_permissions') return initial
    if (name === 'metric_volumes') return [{ id: 'a'.repeat(64), label: '系统卷 /' }]
    if (name === 'watch_metrics') return watches().length
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps live zero distinct from expired, offline and disabled data without polling', async () => {
  vi.useFakeTimers()
  const { result, rerender } = renderHook((m: Metric[]) => useMetrics(m),
    { initialProps: ['upload', 'download'] as Metric[] })
  rerender(['download', 'upload', 'download'])
  expect(watches()).toHaveLength(1)
  push(0, rate(0))
  expect(currentValue(result.current.download)).toBe(0)
  act(() => vi.advanceTimersByTime(3000))
  expect(result.current.download?.status).toBe('expired')
  expect(result.current.download?.value).toBeUndefined()
  for (const status of ['offline', 'disabled'] as const) {
    push(0, rate(5))
    push(0, { ...rate(0), status, value: undefined })
    expect(currentValue(result.current.download)).toBeUndefined()
  }
  expect(watches()).toHaveLength(1)
  await act(async () => rerender([]))
  expect(result.current).toEqual({})
  expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 1 })
})

it('drops late messages and releases a subscription even if setup finishes after cleanup', async () => {
  let finish!: (id: number) => void
  invoke.mockImplementationOnce(() => new Promise<number>(resolve => { finish = resolve }))
  const { result, rerender } = renderHook((m: Metric[]) => useMetrics(m),
    { initialProps: ['download'] as Metric[] })
  push(0, rate(5))
  rerender(['upload'])
  push(0, rate(37))
  expect(result.current.download).toBeUndefined()
  await act(async () => finish(9))
  expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 9 })
})

it('settings default to no sampling, preview only granted values, and release when hidden', async () => {
  render(<MetricSettings />)
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('本机资源监控'))
  const network = await screen.findByLabelText('整机下载和上传速度')
  expect(watches()).toHaveLength(0)
  expect(invoke).not.toHaveBeenCalledWith('metric_volumes')
  fireEvent.click(network)
  await waitFor(() => expect(watches()).toHaveLength(1))
  expect(invoke).toHaveBeenCalledWith('set_metric_permissions', { permissions: { ...initial, network: true } })
  expect(watches()[0]![1].metrics).toEqual(['download', 'upload'])
  push(0, rate(2000000))
  expect(screen.getByText('2.0 MB/s')).toBeTruthy()
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 1 })
  visible.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await waitFor(() => expect(watches()).toHaveLength(2))
  fireEvent.click(network)
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 2 }))
  expect(screen.queryByText('2.0 MB/s')).toBeNull()
})

it('volume enumeration is explicit and failed writes keep the prior grant and hide OS details', async () => {
  render(<MetricSettings />)
  fireEvent.click(screen.getByText('本机资源监控'))
  fireEvent.click(await screen.findByText('列出本地卷'))
  await screen.findByText('系统卷 /')
  expect(watches()).toHaveLength(0)
  const volume = screen.getByRole('combobox') as HTMLSelectElement
  invoke.mockRejectedValueOnce('raw private path')
  fireEvent.change(volume, { target: { value: 'a'.repeat(64) } })
  expect((await screen.findByRole('alert')).textContent).not.toContain('raw private path')
  expect(volume.value).toBe('')
  expect(watches()).toHaveLength(0)
  fireEvent.change(volume, { target: { value: 'a'.repeat(64) } })
  await waitFor(() => expect(watches()).toHaveLength(1))
  expect(watches()[0]![1].metrics).toEqual(['diskFree', 'diskUsed'])
  fireEvent.click(screen.getByText('本机资源监控'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 1 }))
})

it('shows an unavailable disk subscription instead of waiting for a selected volume forever', async () => {
  invoke.mockResolvedValueOnce({ ...initial, volume: 'a'.repeat(64) })
  invoke.mockRejectedValueOnce(new Error('private details'))
  render(<MetricSettings />)
  fireEvent.click(screen.getByText('本机资源监控'))
  expect(await screen.findAllByText('本机监控暂不可用')).toHaveLength(2)
  expect(screen.queryByText(/private details/)).toBeNull()
})

it('discovers extension counters only on request and keeps unavailable devices distinct from a real zero', async () => {
  render(<MetricSettings />)
  fireEvent.click(screen.getByText('本机资源监控'))
  const list = await screen.findByText('列出扩展设备')
  expect(invoke).not.toHaveBeenCalledWith('metric_devices')
  const id = 'a'.repeat(64)
  invoke.mockResolvedValueOnce([
    { metric: 'gpu', id: null, label: 'GPU 0', status: 'denied', reason: '系统拒绝访问' },
    { metric: 'vram', id, label: 'GPU 1', status: 'ready', reason: null },
    { metric: 'diskBusy', id: null, label: '磁盘 0', status: 'unsupported', reason: '暂不支持' },
  ])
  fireEvent.click(list)
  expect(await screen.findByText(/GPU 0 · 系统拒绝访问/)).toBeTruthy()
  expect(screen.getByText(/磁盘 0 · 暂不支持/)).toBeTruthy()
  expect(watches()).toHaveLength(0)
  fireEvent.change(screen.getByLabelText('本地显存已用'), { target: { value: id } })
  await waitFor(() => expect(watches()).toHaveLength(1))
  expect(watches()[0]![1].metrics).toEqual(['vram'])
  push(0, { ...rate(0), metric: 'vram', scope: id, unit: '%', usedBytes: 0, totalBytes: 2 ** 33 })
  expect(screen.getByText(/0.0% · 0.00 \/ 8.00 GiB/)).toBeTruthy()
  push(0, { ...rate(0), metric: 'vram', scope: id, unit: '%', value: undefined, status: 'missing', reason: '设备不可用' })
  expect(screen.queryByText(/8.00 GiB/)).toBeNull()
  expect(screen.getByText('设备不可用')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('本地显存已用'), { target: { value: '' } })
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 1 }))
})

it('shows the engine definition and clears the previous physical disk when its slot is reused', async () => {
  const old = 'a'.repeat(64), replacement = 'b'.repeat(64)
  invoke.mockResolvedValueOnce({ ...initial, diskBusy: old })
  render(<MetricSettings />)
  fireEvent.click(screen.getByText('本机资源监控'))
  await waitFor(() => expect(watches()).toHaveLength(1))
  expect(screen.getByText(/最忙引擎/)).toBeTruthy()
  const reading: Reading = { ...rate(99), metric: 'diskBusy', unit: '%', scope: old }
  push(0, reading)
  expect(screen.getByText('99.0%')).toBeTruthy()
  invoke.mockResolvedValueOnce([
    { metric: 'diskBusy', id: replacement, label: '物理磁盘 0', status: 'ready', reason: null },
  ])
  fireEvent.click(screen.getByText('列出扩展设备'))
  expect(await screen.findByText(/原设备不可用/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalledWith('set_metric_permissions', expect.anything())
  fireEvent.change(screen.getByLabelText('物理磁盘繁忙度'), { target: { value: replacement } })
  await waitFor(() => expect(screen.queryByText('99.0%')).toBeNull())
  push(0, { ...reading, sampledAt: Date.now(), grantRevision: 1 })
  expect(screen.queryByText('99.0%')).toBeNull()
  push(0, { ...reading, sampledAt: Date.now(), grantRevision: 2, scope: replacement, value: 0 })
  expect(screen.getByText('0.0%')).toBeTruthy()
  expect(watches()).toHaveLength(1)
})

it.each(localDeadlineCases)('applies the local deadline once for sender offset %i ms', (delta, accepted) => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['download']))
  const now = Date.now(), sampledAt = now + delta
  const item = { ...rate(0), sampledAt, expiresAt: sampledAt + 3000, grantRevision: 7 }
  push(0, item)
  expect(result.current.download).toMatchObject({ sampledAt, expiresAt: item.expiresAt })
  expect(currentValue(result.current.download)).toBe(accepted ? 0 : undefined)
  act(() => vi.advanceTimersByTime(50))
  push(0, { ...item, value: 72, grantRevision: 8 })
  expect(currentValue(result.current.download)).toBe(accepted ? 0 : undefined)
  if (!accepted) {
    expect(result.current.download?.status).toBe('clock')
    expect(result.current.download?.value).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    return
  }
  const lifetime = 3000 + Math.min(delta, 0)
  expect(currentValue(result.current.download, now + lifetime)).toBeUndefined()
  act(() => vi.advanceTimersByTime(lifetime - 51))
  expect(currentValue(result.current.download)).toBe(0)
  act(() => vi.advanceTimersByTime(1))
  expect(result.current.download?.status).toBe('expired')
  push(0, { ...item, grantRevision: 9 })
  expect(result.current.download?.status).toBe('expired')
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the newest value, enforces host lifetimes and rechecks one timer on resume', () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['download', 'vram']))
  const now = Date.now()
  const video: Reading = { ...rate(50), metric: 'vram', unit: '%', scope: 'a'.repeat(64),
    usedBytes: 1000, totalBytes: 2000, sampledAt: now + 16, expiresAt: now + 15_016 }
  push(0, rate(3), video, { ...rate(9), sampledAt: now - 1, expiresAt: now + 2999 }, { ...rate(7), metric: 'cpu' })
  expect(currentValue(result.current.download)).toBe(3)
  expect(result.current.cpu).toBeUndefined()
  expect(vi.getTimerCount()).toBe(1)
  vi.setSystemTime(now + 3000)
  fireEvent(document, new Event('visibilitychange'))
  expect(result.current.download?.status).toBe('expired')
  expect(currentValue(result.current.vram)).toBe(50)
  expect(vi.getTimerCount()).toBe(1)
  vi.setSystemTime(now + 15_000)
  fireEvent(window, new Event('pageshow'))
  push(0, video)
  expect(result.current.vram?.status).toBe('expired')
  for (const field of ['value', 'usedBytes', 'totalBytes']) expect(result.current.vram).not.toHaveProperty(field)
  expect(vi.getTimerCount()).toBe(0)
  expect(watches()).toHaveLength(1)
})

it('enforces revocations, device switches and reauthorizations before accepting even newer timestamps', async () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['vram']))
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  const gpu = (scope: string, grantRevision?: number): Reading => ({
    ...rate(20), metric: 'vram', unit: '%', scope, grantRevision, usedBytes: 2000, totalBytes: 10000,
  })
  push(0, gpu(a))
  expect(currentValue(result.current.vram)).toBe(20)
  push(0, gpu(b, 4))
  act(() => vi.advanceTimersByTime(10))
  push(0, gpu(a, 3), gpu(a), gpu(a, 4), gpu(a, NaN), gpu(a, -1), gpu(a, 4.5), gpu(a, 2 ** 32))
  expect(result.current.vram?.scope).toBe(b)
  expect(currentValue(result.current.vram)).toBe(20)
  push(0, { ...gpu('device', 5), status: 'disabled' })
  expect(result.current.vram?.status).toBe('disabled')
  for (const field of ['value', 'usedBytes', 'totalBytes']) expect(result.current.vram).not.toHaveProperty(field)
  push(0, gpu(b, 4), gpu(b), gpu(b, 5))
  expect(result.current.vram?.status).toBe('disabled')
  push(0, { ...gpu(b, 6), status: 'warming' })
  act(() => vi.advanceTimersByTime(100))
  push(0, gpu(b, 4), gpu(b))
  expect(result.current.vram?.status).toBe('warming')
  push(0, gpu(b, 6))
  expect(currentValue(result.current.vram)).toBe(20)
  await act(async () => fireEvent(window, new Event('pagehide')))
  push(0, gpu(a, 9))
  expect(result.current).toEqual({})
  expect(invoke).toHaveBeenCalledWith('unwatch_metrics', { watchId: 1 })
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects malformed or elapsed lifetimes and emits only anonymous ingress decisions in test mode', () => {
  vi.useFakeTimers()
  const trace: unknown[] = []
  function inspect(event: Event) { trace.push((event as CustomEvent).detail) }
  window.addEventListener('ai-fairy:metric-check', inspect)
  try {
    const { result } = renderHook(() => useMetrics(['download']))
    const now = Date.now()
    for (const [start, end] of [[1, 1], [2, 1], [3, 3004], [4.5, 3004], [17, 3017], [3_600_000, 3_603_000]] as const) {
      push(0, { ...rate(7), sampledAt: now + start, expiresAt: now + end })
      expect(result.current.download?.status).toBe('clock')
      expect(currentValue(result.current.download)).toBeUndefined()
    }
    push(0, { ...rate(7), sampledAt: now - 3000, expiresAt: now })
    expect(result.current.download?.status).toBe('expired')
    push(0, { ...rate(7), scope: 'private-device-name' })
    push(0, { ...rate(0), sampledAt: now + 4, expiresAt: now + 3004 })
    expect(currentValue(result.current.download)).toBe(0)
    expect(trace).toEqual([1, 2, 3, null, 17, 3_600_000, -3000, 0, 4].map((offsetMs, i) => ({
      metric: 'download', status: 'ready', offsetMs, remainingMs: i === 8 ? 3000 : 0,
      reason: i < 6 ? 'clock' : ['expired', 'scope', 'accepted'][i - 6],
    })))
  } finally { window.removeEventListener('ai-fairy:metric-check', inspect) }
})

it('clears values on denied or disabled even if the native wall clock went back', () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['download']))
  for (const [grantRevision, status] of [[1, 'denied'], [2, 'disabled']] as const) {
    push(0, { ...rate(5), grantRevision })
    expect(currentValue(result.current.download)).toBe(5)
    vi.setSystemTime(Date.now() - 30_000)
    push(0, { ...rate(5), grantRevision, status })
    expect(result.current.download?.status).toBe(status)
    expect(result.current.download?.value).toBeUndefined()
  }
})

it('replays 60 distinct preview samples and keeps real zeros readable until the last deadline', async () => {
  invoke.mockResolvedValueOnce({ ...initial, network: true })
  render(<MetricSettings />)
  fireEvent.click(screen.getByText('本机资源监控'))
  await waitFor(() => expect(watches()).toHaveLength(1))
  vi.useFakeTimers()
  const offsets = [-100, 0, 1, 3, 4, 16]
  for (let i = 0; i < 60; i++) {
    const sampledAt = Date.now() + offsets[i % offsets.length]!
    const item = { ...rate(0), sampledAt, expiresAt: sampledAt + 3000 }
    push(0, item)
    expect(screen.getByText('0 B/s')).toBeTruthy()
    if (i < 59) act(() => vi.advanceTimersByTime(1000))
  }
  act(() => vi.advanceTimersByTime(3000))
  expect(screen.getByText('读数已过期')).toBeTruthy()
  expect(screen.queryByText('0 B/s')).toBeNull()
  expect(watches()).toHaveLength(1)
})

it('does not restore a previous subscription during a rapid switch away and back', async () => {
  const { result, rerender } = renderHook((m: Metric[]) => useMetrics(m), { initialProps: ['download'] as Metric[] })
  push(0, { ...rate(4), grantRevision: 3 })
  rerender(['upload'])
  rerender(['download'])
  push(0, { ...rate(8), grantRevision: 4 })
  expect(result.current.download).toBeUndefined()
  push(2, { ...rate(0), grantRevision: 5 })
  expect(currentValue(result.current.download)).toBe(0)
  await act(async () => {})
  expect(invoke.mock.calls.filter(([name]) => name === 'unwatch_metrics')).toHaveLength(2)
})

it('rejects replay through a bad-clock status without poisoning subsequent valid samples', () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['download']))
  const now = Date.now()
  const first = { ...rate(3), sampledAt: now + 16, expiresAt: now + 3016 }
  push(0, first)
  act(() => vi.advanceTimersByTime(3000))
  push(0, { ...rate(7), sampledAt: now + 90_000, expiresAt: now + 93_000 })
  push(0, first)
  expect(currentValue(result.current.download)).toBeUndefined()
  push(0, rate(9))
  expect(currentValue(result.current.download)).toBe(9)
})

it('clears the old clock on wake and accepts a new sample after a backward jump', () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useMetrics(['download']))
  const first = rate(8)
  push(0, first)
  vi.setSystemTime(Date.now() - 3_600_000)
  fireEvent(window, new Event('pageshow'))
  expect(result.current.download?.status).toBe('clock')
  push(0, rate(0))
  expect(currentValue(result.current.download)).toBe(0)
})
