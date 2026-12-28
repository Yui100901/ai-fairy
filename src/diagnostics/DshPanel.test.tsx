// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults, type Profile } from '../profiles/model'
import type { QuotaApi, Snapshot } from '../panels/quota/api'
import { DshPanel } from './DshPanel'

afterEach(cleanup)
const profile: Profile = { ...defaults().pets[0]!, id:'dsh', runtime:'dsh', app:'dsh', name:'小鲸' }
const rows: Snapshot = { runtime:'dsh', accountRef: null, observedAt: Date.now(),
  items: ['CNY', 'USD'].map((currency, i) => ({ currency, remaining: 6 + i, id:currency, group:'充值钱包',
    window:'', resetAt: null, unit: 'currency' })) }

it('uses explicit switches and only reads the active wallet on request', async () => {
  const save = vi.fn(async () => {})
  const read = vi.fn<QuotaApi['read']>(async () => rows)
  const show = (dshEnabled = false, dshBalance = false) =>
    <DshPanel profile={{...profile, dshEnabled, dshBalance}} save={save} api={{ read }} />
  const { rerender } = render(show())
  expect(screen.queryByText('查询当前钱包')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByLabelText('启用 DSH 精灵')) })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'dsh' }), { dshEnabled: true })
  rerender(show(true))
  expect(screen.queryByText('查询当前钱包')).toBeNull()
  rerender(show(true, true))
  expect(read).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('查询当前钱包')) })
  expect(read).toHaveBeenCalledWith('dsh')
  expect(screen.getByText(/6 CNY/)).toBeTruthy()
  expect(screen.getByText(/7 USD/)).toBeTruthy()
  expect(screen.queryByText(/13|%/, { selector: '.dsh-wallet > p' })).toBeNull()
  read.mockRejectedValueOnce('missing')
  await act(async () => { fireEvent.click(screen.getByText('查询当前钱包')) })
  expect(screen.getByText(/未找到 DSH 或余额插件/)).toBeTruthy()
  expect(screen.queryByText(/6 CNY/)).toBeNull()
  let finish!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(screen.getByText('查询当前钱包'))
  rerender(show(true))
  await act(async () => finish(rows))
  rerender(show(true, true))
  expect(screen.queryByText(/6 CNY/)).toBeNull()
})

it('rejects mismatched sources, repeated wallets, unknown currencies and non-money values', async () => {
  const read = vi.fn<QuotaApi['read']>()
  render(<DshPanel profile={{...profile, dshEnabled: true, dshBalance: true}} api={{read}} save={vi.fn()}/>)
  const first = rows.items[0]!
  for (const altered of [{runtime: 'codex' as const}, {items:[first, first]}, {items: [{...first, currency: '???'}]},
    {items:[{...first, unit: 'percent' as const}]}]) {
    read.mockResolvedValueOnce({...rows, ...altered})
    await act(async () => { fireEvent.click(screen.getByText('查询当前钱包')) })
    expect(screen.getByText(/余额刷新失败/)).toBeTruthy()
    expect(screen.queryByText(/6 CNY/)).toBeNull()
  }
})
