// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { config, fixture, view } from '../../../tests/quotaFixture'
import { useQuotaReminders } from '../../reminders/dispatch'
import type { Snapshot } from '../../quota/api'

afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

it('keeps one channel across visibility, revisions and busy state, with no webview timer', async () => {
  vi.useFakeTimers()
  const { reminders, emit, host } = fixture()
  const state = { busy: false, pets: [], blocked: [], open: [], account: vi.fn(), show: vi.fn(), clear: vi.fn() }
  const ui = renderHook(() => useQuotaReminders(reminders, state))
  await act(async () => emit(config()))
  const baseline = vi.getTimerCount()
  document.dispatchEvent(new Event('visibilitychange'))
  state.busy = true
  ui.rerender()
  await act(async () => vi.advanceTimersByTimeAsync(7_200_000))
  expect(vi.getTimerCount()).toBeLessThanOrEqual(baseline)
  expect(reminders.listen).toHaveBeenCalledOnce()
  expect(reminders.presence).toHaveBeenLastCalledWith(123, true, [], document.hidden)
  expect(host.quota.read).not.toHaveBeenCalled()
  ui.unmount()
  expect(reminders.dispose).toHaveBeenCalledOnce()
})

it('shows account-confirmed history only as stale display data and never starts an alert', async () => {
  const { reminders, emit } = fixture()
  const state = { busy: false, pets: [], blocked: [], open: [], account: vi.fn(), show: vi.fn(), clear: vi.fn() }
  const ui = renderHook(() => useQuotaReminders(reminders, state))
  const snapshot: Snapshot = { runtime: 'codex', accountRef: 'opaque', items: [], observedAt: Date.now() }
  await act(async () => {
    emit(config())
    emit(view(snapshot, 'network'))
  })
  expect(ui.result.current.balances.codex?.error).toBe('网络暂不可用')
  expect(ui.result.current.balances.codex?.snapshot).toBe(snapshot)
  expect(state.show).not.toHaveBeenCalled()
  expect(state.account).not.toHaveBeenCalled()
  act(() => emit({ kind: 'account', source: 'codex', accountRef: null }))
  expect(state.account).toHaveBeenCalledWith('codex', null)
  act(() => emit({ kind: 'error' }))
  expect(ui.result.current.balances).toEqual({})
  expect(ui.result.current.prefs.failed).toBe(true)
  expect(JSON.stringify(localStorage)).not.toContain('opaque')
})

it('keeps account changes separate from expired wallet samples', async () => {
  const { reminders, emit } = fixture()
  const state = { busy: false, pets: [], blocked: [], open: [], account: vi.fn(), show: vi.fn(), clear: vi.fn() }
  const ui = renderHook(() => useQuotaReminders(reminders, state))
  await act(async () => {
    emit(config())
    emit({ kind: 'view', source: 'codex', snapshot: null, reading: 1, busy: false, error: 'stale', status: null, limits: [] })
  })
  expect(ui.result.current.balances.codex?.error).toBe('登录状态已变化')
})
