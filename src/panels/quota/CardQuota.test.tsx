// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Workbench } from '../../App'
import { config, fixture, view } from '../../../tests/quotaFixture'
import type { QuotaItem, Snapshot } from '../../quota/api'

afterEach(() => { cleanup(); localStorage.clear() })

const card = (name = '小白') => within(screen.getByRole('article', { name }))
const row = (remaining: number | null, fields: Partial<QuotaItem> = {}): QuotaItem => ({
  id: 'codex/primary', group: 'Codex', window: '5 小时', unit: 'percent', remaining, resetAt: null, ...fields,
})
const sample = (items: QuotaItem[]): Snapshot => ({
  runtime: 'codex', accountRef: 'acct-1234567890abcdef', observedAt: Date.now(), items,
})

it('shares native projections across cards and removes old windows when an account or binding changes', async () => {
  const { host, emit } = fixture()
  render(<Workbench host={host} />)
  await act(async () => {
    emit(config({ assigned: { codex: 'codex', antigravity: 'codex' },
      rules: { ...config().rules, selected: { antigravity: 'codex' } } }))
    emit(view(sample([row(64), row(11, { id: 'codex/secondary', window: '7 天' }),
      row(17, { id: 'codex/model', group: 'private' })])))
  })
  for (const name of ['小白', '星星']) {
    expect(card(name).getByText('64%')).toBeTruthy()
    expect(card(name).getByText('11%')).toBeTruthy()
    expect(card(name).queryByText('17%')).toBeNull()
  }
  act(() => {
    emit(config())
    emit(view({ ...sample([row(8, { id: 'codex/secondary', window: '7 天' })]), accountRef: 'new' }))
  })
  expect(card().queryByText('64%')).toBeNull()
  expect(card().getByText('8%')).toBeTruthy()
  expect(card('星星').queryByText('8%')).toBeNull()
  act(() => emit(view(sample([row(8)]), 'network')))
  expect(card().queryByText('8%')).toBeNull()
  expect(host.quota.read).not.toHaveBeenCalled()
})

it('links to the same source and requests an explicit refresh without launching a CLI', async () => {
  const { host, emit, reminders } = fixture()
  render(<Workbench host={host} />)
  await act(async () => { emit(config()); emit(view(sample([row(0)]))) })
  expect(card().getByText('0%')).toBeTruthy()
  fireEvent.click(card().getByRole('button', { name: '额度详情' }))
  const source = within(screen.getByRole('region', { name: 'Codex 额度' }))
  await act(async () => { fireEvent.click(source.getByText('刷新')) })
  expect(reminders.edit).toHaveBeenCalledWith(123, 1, { kind: 'refresh', source: 'codex' })
  expect(host.quota.read).not.toHaveBeenCalled()
})
