// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { currentValue, useMetrics, type Metric, type Reading } from './client'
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
