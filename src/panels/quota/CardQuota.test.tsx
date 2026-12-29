// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workbench } from '../../App'
import { defaults } from '../../profiles/model'
import type { QuotaApi, QuotaItem, Snapshot } from '../../quota/api'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const home = () => fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
const alerts = () => fireEvent.click(screen.getByRole('tab', { name: '提醒与状态' }))
const card = (name = '小白') => within(screen.getByRole('article', { name }))
const source = (name = 'Codex') => screen.getByRole('region', { name: name + ' 额度' })
const click = async (button: string, name?: string) => act(async () => {
  fireEvent.click(within(source(name)).getByRole('button', { name: button }))
})

const row = (remaining: number | null, fields: Partial<QuotaItem> = {}): QuotaItem => ({
  id: 'codex/primary', group: 'Codex', window: '5 小时', unit: 'percent', remaining, resetAt: null, ...fields,
})
const sample = (items: QuotaItem[]): Snapshot => ({
  runtime: 'codex', accountRef: 'acct-1234567890abcdef', observedAt: Date.now(), items,
})

async function mount(shared = false) {
  const profiles = defaults()
  if (shared) profiles.pets[1]!.runtime = 'codex'
  const read = vi.fn<QuotaApi['read']>(async () => sample([row(64)]))
  const watch = vi.fn<Required<QuotaApi>['watch']>(async () => () => {})
  let notify!: () => void
  const host = {
    list: async () => [], watch: async () => vi.fn(), drag: vi.fn(), show: vi.fn(),
    quota: { read, watch },
    profiles: {
      list: async () => structuredClone(profiles), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
      watch: async (refresh: () => void) => { notify = refresh; return vi.fn() },
    },
  }
  await act(async () => { render(<Workbench host={host} />) })
  return { read, watch, profiles, changed: () => act(async () => { notify() }) }
}

it('links each pet to its opt-in control and mirrors the real windows and model groups without new reads', async () => {
  const { read } = await mount()
  expect(screen.getByRole('region', { name: '我的精灵' }).textContent).not.toMatch(/模拟|35%/)
  expect(card().getByText('未启用')).toBeTruthy()
  fireEvent.click(card().getByText('额度设置'))
  expect(screen.getByRole('tab', { name: '提醒与状态', selected: true })).toBeTruthy()
  expect(document.activeElement).toBe(within(source()).getByText('启用查询'))
  expect(read).not.toHaveBeenCalled()

  read.mockResolvedValueOnce(sample([
    row(13, { id: 'other/primary', group: '专用组' }),
    row(72, { window: '7 天' }),
    row(0, { id: 'codex/secondary' }),
  ]))
  await click('启用查询')
  home()
  expect(card().getAllByRole('meter').map(m => m.getAttribute('value'))).toEqual(['0', '72'])
  expect(card().getByText('0%')).toBeTruthy()
  expect(card().getByText('7 天')).toBeTruthy()
  expect(card().queryByText('13%')).toBeNull()
  expect(card('星星').queryByRole('meter')).toBeNull()
  fireEvent.click(card().getByText('额度详情'))
  expect(document.activeElement).toBe(source())
  expect(within(source()).getByText('13%')).toBeTruthy()

  read.mockResolvedValueOnce({ ...sample([
    row(43, { group: '模型一' }), row(5, { group: '模型二', unit: 'count' }), row(27, { group: '模型三' }),
  ]), runtime: 'antigravity' })
  await click('启用查询', 'Antigravity')
  home()
  expect(card('星星').getByText('Antigravity 额度 · 3 项')).toBeTruthy()
  expect(card('星星').getByText('43%')).toBeTruthy()
  expect(card('星星').getByText('5 次')).toBeTruthy()
  expect(card().queryByText('43%')).toBeNull()
  alerts()
  expect(within(source('Antigravity')).getByText('27%')).toBeTruthy()
  expect(read.mock.calls).toEqual([['codex'], ['antigravity']])
})

it('shares one monitor, clears both cards on rebind and rejects a late push or pending read', async () => {
  const { read, watch, profiles, changed } = await mount(true)
  alerts()
  await click('启用查询')
  expect(read).toHaveBeenCalledOnce()
  expect(watch).toHaveBeenCalledOnce()
  home()
  for (const name of ['小白', '星星']) expect(card(name).getByText('64%')).toBeTruthy()
  let finish!: (item: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  alerts()
  await click('刷新')
  home()
  expect(card().getByText('查询中…')).toBeTruthy()
  profiles.pets[0]!.runtime = 'antigravity'
  profiles.pets[0]!.generation++
  await changed()
  await act(async () => {
    watch.mock.calls[0]![0](sample([row(23)]))
    finish(sample([row(24)]))
  })
  for (const name of ['小白', '星星']) {
    expect(card(name).getByText('未启用')).toBeTruthy()
    expect(card(name).queryByRole('meter')).toBeNull()
  }
  expect(read).toHaveBeenCalledTimes(2)
})

it('replaces all windows when a new account reports only its weekly limit', async () => {
  const { read } = await mount()
  alerts()
  await click('启用查询')
  home()
  expect(card().getByText('64%')).toBeTruthy()
  read.mockResolvedValueOnce({
    ...sample([row(86, { id: 'codex/secondary', window: '7 天' })]),
    accountRef: 'acct-fedcba9876543210',
  })
  alerts()
  await click('刷新')
  home()
  expect(card().getByText('86%')).toBeTruthy()
  expect(card().queryByText('5 小时')).toBeNull()
  expect(screen.queryByText('64%')).toBeNull()
})

it('removes stale figures on refresh failure, lost login, expiry and disable', async () => {
  const { read } = await mount()
  alerts()
  await click('启用查询')
  read.mockRejectedValueOnce('network')
  await click('刷新')
  home()
  expect(card().getByText('已过期')).toBeTruthy()
  expect(card().queryByRole('meter')).toBeNull()
  alerts()
  expect(within(source()).getByText('64%')).toBeTruthy()
  read.mockRejectedValueOnce('signedOut')
  await click('刷新')
  home()
  expect(card().getByText('查询失败')).toBeTruthy()
  expect(screen.queryByText('64%')).toBeNull()
  read.mockResolvedValueOnce(sample([row(73, { resetAt: Date.now() - 1 })]))
  alerts()
  await click('刷新')
  home()
  expect(card().getByText('待确认')).toBeTruthy()
  expect(card().queryByRole('meter')).toBeNull()
  read.mockResolvedValueOnce(sample([row(null), row(34, { id: 'other/primary' })]))
  alerts()
  await click('刷新')
  home()
  expect(card().getByText('不可用')).toBeTruthy()
  expect(card().queryByRole('meter')).toBeNull()
  alerts()
  await click('刷新')
  home()
  expect(card().getByText('64%')).toBeTruthy()
  alerts()
  await click('停用')
  home()
  expect(card().getByText('未启用')).toBeTruthy()
  expect(screen.queryByText('64%')).toBeNull()
})
