// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { config, fixture } from '../../tests/quotaFixture'
import { defaults } from '../profiles/model'
import type { Event } from './client'
import { useQuotaReminders } from './dispatch'

afterEach(cleanup)
const item = { id: 'codex/primary', group: '本地测试', window: '5 小时', unit: 'percent' as const, remaining: 8, resetAt: null }
const reading = (reading: number, accountRef: string): Event => ({
  kind: 'view', source: 'codex', reading, busy: false, error: null, status: null, limits: [],
  snapshot: { runtime: 'codex', accountRef, items: [item], observedAt: Date.now() },
})
const offer = { kind: 'offer', ticket: 41, id: 'codex', revision: 0 } as const
const show = () => ({ ...offer, kind: 'show', item, motion: null, level: 'urgent',
  percent: 8, expires: Date.now() + 4500, voiceUntil: Date.now() + 3000 } as const)

async function mount() {
  const { emit, reminders, host } = fixture()
  const state = { busy: false, open: [], blocked: [], pets: defaults().pets,
    show: vi.fn(), clear: vi.fn(), account: vi.fn() }
  const ui = renderHook(() => useQuotaReminders(reminders, state))
  await act(async () => {
    emit(config())
    emit({ kind: 'account', source: 'codex', accountRef: 'first' })
    emit(reading(5, 'first'))
  })
  return { ui, emit, state, reminders, host }
}

it('withdraws the visible alert and voice on a profile change and ignores late tickets', async () => {
  const { ui, emit, state, reminders, host } = await mount()
  act(() => { emit(offer); emit(show()); emit(show()) })
  expect(state.show).toHaveBeenCalledOnce()
  const pet = state.pets[0]!
  state.pets[0] = { ...pet, runtime: 'antigravity', generation: 2, revision: 1 }
  ui.rerender()
  expect(ui.result.current.routing!.source(state.pets[0]!)).toBeUndefined()
  expect(state.clear).toHaveBeenCalledWith('codex', 41)
  act(() => emit(show()))
  expect(state.show).toHaveBeenCalledOnce()
  expect(reminders.edit).not.toHaveBeenCalled()
  expect(host.quota.read).not.toHaveBeenCalled()
})

it('rejects an old offer after hiding the source, including when it is selected again', async () => {
  const { emit, state } = await mount()
  act(() => {
    emit(offer)
    emit(config({ assigned: {}, active: [], rules: { ...config().rules, revision: 2, selected: { codex: 'off' } } }))
    emit(config({ rules: { ...config().rules, revision: 3 } }))
    emit(offer)
    emit(show())
  })
  expect(state.show).not.toHaveBeenCalled()
})

it('clears a departed account before the next read and ignores old data and voice offers', async () => {
  const { ui, emit, state } = await mount()
  act(() => {
    emit(offer)
    emit({ kind: 'account', source: 'codex', accountRef: 'second' })
    emit(reading(5, 'first'))
    emit(show())
  })
  expect(ui.result.current.balances.codex).toBeUndefined()
  expect(state.show).not.toHaveBeenCalled()
  act(() => {
    emit(reading(6, 'second'))
    emit(reading(5, 'second'))
    emit({ ...offer, ticket: 43 })
    emit({ ...show(), ticket: 43 })
  })
  expect(ui.result.current.balances.codex?.reading).toBe(6)
  expect(state.show).toHaveBeenCalledOnce()
  act(() => emit({ kind: 'account', source: 'codex', accountRef: null }))
  expect(state.clear).toHaveBeenCalledWith('codex', 43)
  expect(ui.result.current.balances.codex).toBeUndefined()
})

it('keeps a quota handoff across an interleaved resource offer and a monitor-only revision', async () => {
  const { emit, state, reminders } = await mount()
  act(() => {
    emit({ ...offer, monitor: false })
    emit({ ...offer, monitor: true, ticket: 42 })
    emit(config({ rules: { ...config().rules, revision: 2 } }))
    emit(show())
    emit(show())
    emit({ kind: 'clear', id: 'codex', ticket: 42 })
    emit(config({ rules: { ...config().rules, revision: 3 } }))
  })
  expect(reminders.respond.mock.calls).toEqual([[41, true], [42, true]])
  expect(state.show).toHaveBeenCalledOnce()
  expect(state.clear).not.toHaveBeenCalledWith('codex', 41)
  act(() => emit({ kind: 'account', source: 'codex', accountRef: null }))
  expect(state.clear).toHaveBeenCalledWith('codex', 41)
})

it('declines revoked quota offers without disabling resource offers for that original', async () => {
  const { emit, state, reminders } = await mount()
  act(() => {
    emit(config({ assigned: {}, active: [], rules: { ...config().rules, revision: 2, selected: { codex: 'off' } } }))
    emit({ ...offer, monitor: false })
    emit({ ...offer, monitor: true, ticket: 42 })
    emit(show())
    emit({ ...show(), ticket: 42, item: null, resource: '物理内存持续超限' })
  })
  expect(reminders.respond.mock.calls).toEqual([[41, false], [42, true]])
  expect(state.show).toHaveBeenCalledOnce()
  expect(state.show).toHaveBeenCalledWith(expect.objectContaining({ ticket: 42 }))
})
