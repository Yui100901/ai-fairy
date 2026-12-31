// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { describe as feedback, useReactions } from '../pet/reactions'
import { workPoses } from '../work/model'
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

it('keeps a work confirmation visible while a second original receives the resource alert', async () => {
  const { reminders, emit } = fixture()
  const base = input()
  const [first, second] = [base.pets[0]!, base.pets[1]!]
  const ui = renderHook(() => {
    const actions = useReactions()
    useQuotaReminders(reminders, { ...base, blocked: [first.id], show: actions.quota, clear: actions.clearQuota })
    return actions
  })
  await act(async () => emit(config()))
  const offer = { kind: 'offer', id: first.id, revision: first.revision, ticket: 100 } as const
  act(() => emit(offer))
  expect(reminders.respond).toHaveBeenCalledWith(100, false)
  const next = { ...offer, id: second.id, revision: second.revision, ticket: 101 }
  act(() => emit(next))
  expect(reminders.respond).toHaveBeenCalledWith(101, true)
  const answer = { ...next, kind: 'show', motion: 'idle', item: null, percent: null, level: 'low',
    resource: '物理内存已用持续超限 · 96.0 %', voiceUntil: null, expires: Date.now() + 4500 } as const
  act(() => {
    emit({ ...answer, ...offer, kind: 'show' })
    emit(answer)
    emit({ kind: 'clear', id: second.id, ticket: 100 })
  })
  expect(ui.result.current.current[first.id]).toBeUndefined()
  const prompt = feedback(ui.result.current.current[first.id] ?? { action: 'work-waiting' })
  expect(prompt.message).toBe(workPoses['work-waiting'].message)
  expect(feedback(ui.result.current.current[second.id]!).message).toBe(answer.resource)
  act(() => emit({ kind: 'clear', id: second.id, ticket: 101 }))
  expect(ui.result.current.current[second.id]).toBeUndefined()
})
