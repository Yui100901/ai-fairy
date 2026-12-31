// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import type { Reading } from '../metrics/client'
import { config } from '../../tests/quotaFixture'
import { defaults } from '../profiles/model'
import { describe } from '../pet/reactions'
import { MonitorRules } from './MonitorRules'
import type { Preferences } from './rules'

const invoke = vi.hoisted(() => vi.fn(async (_name: string, _args?: unknown) => ({ revision: 1, network: true, volume: 'a'.repeat(64) })))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true, Channel: class { constructor(public send: (batch: Reading[]) => void) {} } }))
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers() })
const pet = defaults().pets[0]!
const prefs = (): Preferences => ({ rules: config().rules, failed: false, unavailable: false, error: '',
  monitor: vi.fn(), present: vi.fn(), route: vi.fn(), monitors: [] })

it('sends only an explicit per-pet draft, never a reading or an observed duration', async () => {
  const settings = prefs()
  render(<MonitorRules prefs={settings} pet={pet} focus="upload" />)
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('启用这条提醒').matches(':disabled')).toBe(false))
  expect(screen.getByLabelText<HTMLInputElement>('启用这条提醒').checked).toBe(false)
  fireEvent.click(screen.getByLabelText('启用这条提醒'))
  fireEvent.click(screen.getByLabelText('安静时段'))
  fireEvent.change(screen.getByLabelText('速率单位'), { target: { value: 'MiB/s' } })
  fireEvent.change(screen.getByLabelText('恢复值（含）'), { target: { value: '20' } })
  expect(screen.getByText<HTMLButtonElement>('保存资源规则').disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('触发值（含）'), { target: { value: '25' } })
  expect(settings.monitor).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('保存资源规则'))
  expect(settings.monitor).toHaveBeenCalledWith(pet.id, 'upload', {
    enabled: true, scope: 'machine', high: 25, low: 20, highSeconds: 30, lowSeconds: 30, cooldown: 600, unit: 'MiB/s',
    quiet: { from: 1320, until: 480 }, feedback: { mode: 'bubble', silent: true, voice: false },
  })
  expect(invoke.mock.calls).toEqual([['metric_permissions']])
})

it('keeps the original volume explicit when it is no longer granted', async () => {
  const settings = prefs()
  settings.monitors = [{ id: pet.id, metric: 'diskUsed', high: true, reason: '未授权', rule: {
    enabled: true, high: 90, low: 80, unit: '%', highSeconds: 120, lowSeconds: 30,
    quiet: null, scope: 'b'.repeat(64), cooldown: 600, feedback: { mode: 'display', silent: true, voice: false },
  } }]
  await act(async () => { render(<MonitorRules prefs={settings} pet={pet} focus="diskUsed" />) })
  expect(screen.getByLabelText<HTMLSelectElement>('本地卷').value).toBe('b'.repeat(64))
  expect(settings.monitor).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('删除资源规则'))
  expect(settings.monitor).toHaveBeenCalledWith(pet.id, 'diskUsed', null)
  expect(invoke.mock.calls).toEqual([['metric_permissions']])
})

it('renders the native reading without inferring a completed download or a quota change', () => {
  const result = describe({ action: 'restored', motion: 'idle', alert: {
    ticket: 1, id: pet.id, revision: 2, kind: 'show', level: 'restored', resource: '下载速率已回落 · 10.0 MB/s',
    percent: null, motion: 'idle', item: null, expires: 1, voiceUntil: null,
  } })
  expect(result.message).toBe('下载速率已回落 · 10.0 MB/s')
  expect(result.action).toBe('idle')
})

it('keeps unsupported extensions preview-only and saves the chosen GPU with editable defaults', async () => {
  const settings = prefs()
  const id = 'a'.repeat(64)
  const grants = { revision: 2, volume: '', network: false, gpu: id }
  invoke.mockResolvedValueOnce(grants)
  await act(async () => { render(<MonitorRules prefs={settings} pet={pet} focus="vram" />) })
  expect(screen.getByText<HTMLButtonElement>('保存资源规则').disabled).toBe(true)
  expect(screen.getByText(/配置预览/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('电脑指标'), { target: { value: 'gpu' } })
  fireEvent.click(screen.getByLabelText('启用这条提醒'))
  fireEvent.click(screen.getByText('保存资源规则'))
  expect(settings.monitor).toHaveBeenCalledWith(pet.id, 'gpu', expect.objectContaining({
    scope: id, enabled: true, high: 95, low: 85, highSeconds: 60, lowSeconds: 30,
  }))
})

it.each(localDeadlineCases)('only changes the readout for an offset of %i ms, leaving the native alarm intact', async (delta, accepted) => {
  vi.useFakeTimers()
  const settings = prefs()
  settings.monitors = [{ id: pet.id, metric: 'download', high: true, reason: '等待恢复', rule: {
    enabled: true, high: 20, low: 15, unit: 'MB/s', highSeconds: 30, lowSeconds: 30,
    quiet: null, scope: 'machine', cooldown: 600, feedback: { mode: 'display', silent: true, voice: false },
  } }]
  await act(async () => { render(<MonitorRules prefs={settings} pet={pet} focus="download" />) })
  const { events } = invoke.mock.calls.find(([name]) => name === 'watch_metrics')![1] as { events: { send(batch: Reading[]): void } }
  const sampledAt = Date.now() + delta
  const item: Reading = { grantRevision: 3, status: 'ready', metric: 'download', unit: 'B/s',
    scope: 'machine', value: 0, sampledAt, expiresAt: sampledAt + 3000 }
  act(() => events.send([item]))
  const readout = screen.getByText(/^当前读数/)
  expect(readout.textContent).toBe('当前读数 · ' + (accepted ? '0.0 B/s' : '读数时间异常'))
  act(() => vi.advanceTimersByTime(3000 + Math.min(delta, 0)))
  act(() => events.send([item]))
  expect(readout.textContent).toBe('当前读数 · ' + (accepted ? '读数已过期' : '读数时间异常'))
  expect(screen.getByRole('status').textContent).toContain('高位 · 等待恢复')
  expect(settings.monitor).not.toHaveBeenCalled()
  expect(settings.present).not.toHaveBeenCalled()
})
