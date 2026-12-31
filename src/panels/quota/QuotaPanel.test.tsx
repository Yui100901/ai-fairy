// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Workbench } from '../../App'
import { config, fixture } from '../../../tests/quotaFixture'
import type { Snapshot } from '../../quota/api'

afterEach(() => { cleanup(); localStorage.clear() })

it('submits only reading, row and limit for the native owner to scope and verify', async () => {
  const { host, emit, reminders } = fixture()
  render(<Workbench host={host} />)
  const snapshot: Snapshot = {
    runtime: 'codex', accountRef: 'account-private', observedAt: Date.now(),
    items: [
      { id: 'a', group: 'private', window: '月度', unit: 'count', remaining: 42, resetAt: null },
      { id: 'b', group: '金', window: '本月', unit: 'currency', currency: 'CNY', remaining: 7.5, resetAt: null },
      { id: 'c', group: '通用', window: '本周', unit: 'percent', remaining: null, resetAt: null },
    ],
  }
  await act(async () => {
    emit(config())
    emit({ kind: 'view', source: 'codex', snapshot, reading: 80, busy: false, error: null,
      status: null, limits: [null, 8, 20] })
  })
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  const panel = within(screen.getByRole('region', { name: 'Codex 额度' }))
  expect(panel.getByText('不可用')).toBeTruthy()
  expect(panel.getByText('剩余不超过 8 CNY时提醒')).toBeTruthy()
  const field = panel.getByLabelText('阈值（次）')
  fireEvent.change(field, { target: { value: '10' } })
  await act(async () => { fireEvent.submit(field.closest('form')!) })
  expect(reminders.edit).toHaveBeenLastCalledWith(123, 1,
    { kind: 'limit', source: 'codex', reading: 80, index: 0, value: 10 })
  expect(screen.queryByText('剩余不超过 10 次时提醒')).toBeNull()
  expect(JSON.stringify(localStorage)).not.toMatch(/account-private|remaining/)
})

it('marks display-only history as expired and never treats a missing amount as zero', async () => {
  const { host, emit, reminders } = fixture()
  render(<Workbench host={host} />)
  await act(async () => {
    emit(config())
    emit({ kind: 'view', source: 'codex', reading: 1, busy: false, error: 'network',
      snapshot: { runtime: 'codex', accountRef: null, observedAt: Date.now(), items: [{
        id: 'codex/primary', group: 'Codex', window: '5 小时', unit: 'percent', remaining: 7, resetAt: null,
      }] }, status: null, limits: [] })
  })
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  expect(screen.getByRole('region', { name: 'Codex 额度' }).textContent).toMatch(/网络暂不可用.*已过期.*7%/)
  expect(reminders.respond).not.toHaveBeenCalled()
})
