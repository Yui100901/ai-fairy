// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { config, fixture } from '../../tests/quotaFixture'
import { useQuotaReminders } from './dispatch'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const input = () => ({
  busy: false, open: [], blocked: [], pets: defaults().pets,
  show: vi.fn(), clear: vi.fn(), account: vi.fn(),
})

it('answers only for the displayed revision, and rejects offers during interruptions', async () => {
  const { reminders, emit } = fixture()
  const state = input()
  const result = renderHook(() => useQuotaReminders(reminders, state))
  await act(async () => emit(config()))
  const offer = { kind: 'offer', id: 'codex', revision: state.pets[0]!.revision, ticket: 90 } as const
  act(() => emit(offer))
  expect(reminders.respond).toHaveBeenCalledWith(90, true)
  act(() => emit({ ...offer, ticket: 92, revision: 1000 }))
  expect(reminders.respond).toHaveBeenCalledWith(92, false)
  state.busy = true
  result.rerender()
  act(() => emit({ ...offer, ticket: 94 }))
  expect(reminders.respond).toHaveBeenCalledWith(94, false)
  expect(reminders.presence).toHaveBeenLastCalledWith(123, true, [], false)
  result.unmount()
  expect(reminders.dispose).toHaveBeenCalledWith(123)
  emit({ kind: 'account', source: 'codex', accountRef: 'old' })
  expect(state.account).not.toHaveBeenCalled()
})

it('withholds previous bindings on migration and trusts only native saved revisions', async () => {
  localStorage.setItem('fairy.quota.routing.v2', JSON.stringify({
    selected: { codex: 'off', antigravity: 'codex' }, disabled: ['qwen'],
  }))
  const { reminders, emit } = fixture()
  const ui = renderHook(() => useQuotaReminders(reminders, input()))
  await act(async () => emit(config()))
  expect(reminders.listen).toHaveBeenCalledWith(expect.any(Function),
    { hidden: ['codex', 'antigravity'], disabled: ['qwen'] })
  reminders.edit.mockRejectedValueOnce('规则已有更新')
  await act(async () => ui.result.current.routing!.toggle('codex'))
  expect(reminders.edit).toHaveBeenCalledWith(123, 1, { kind: 'toggle', source: 'codex', enabled: false })
  expect(ui.result.current.prefs.error).toBe('规则已有更新')
  expect(ui.result.current.prefs.rules.disabled).toEqual([])
  expect(localStorage.getItem('fairy.reminders.v1')).toBeNull()
})

it('does not invent a fallback when the native capability is absent or fails', async () => {
  const { reminders } = fixture()
  reminders.listen.mockRejectedValueOnce('broken')
  const unavailable = renderHook(() => useQuotaReminders(undefined, input()))
  expect(unavailable.result.current.prefs.failed).toBe(true)
  expect(unavailable.result.current.prefs.error).toContain('不支持')
  const broken = renderHook(() => useQuotaReminders(reminders, input()))
  await act(async () => {})
  expect(broken.result.current.prefs.error).toContain('暂停')
  expect(reminders.edit).not.toHaveBeenCalled()
  expect(reminders.presence).not.toHaveBeenCalled()
})
