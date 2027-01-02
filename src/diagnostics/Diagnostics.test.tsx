// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import { Diagnostics } from './Diagnostics'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('does not access runtimes during preview or when expanded', () => {
  vi.mocked(isTauri).mockReturnValueOnce(false)
  const view = render(<Diagnostics />)
  expect(view.container.childElementCount).toBe(0)
  view.rerender(<Diagnostics />)
  fireEvent.click(screen.getByText('本机 AI 检测'))
  expect(invoke).not.toHaveBeenCalled()
})

it('requires separate opt-in and keeps desktop, quota and chat results independent', async () => {
  const version = { cli: 'ready', version: '0.180.0-alpha.5.1', chat: 'unverified', quota: 'untested' }
  vi.mocked(invoke).mockResolvedValueOnce(version).mockResolvedValueOnce(
    { ...version, transport: 'ready', login: 'chatgpt', quota: 'ready' },
  ).mockResolvedValueOnce({ cli: 'missing' })
  render(<Diagnostics running={{ codex: false, antigravity: true }} />)
  fireEvent.click(screen.getByText('本机 AI 检测'))
  const codex = within(screen.getByLabelText('Codex 检测'))
  const agy = within(screen.getByLabelText('Antigravity 检测'))
  fireEvent.click(codex.getByText('检测登录与额度'))
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(codex.getByText('检测版本'))
  await codex.findByText('0.180.0-alpha.5.1')
  fireEvent.click(codex.getByText('检测登录与额度'))
  await codex.findByText('ChatGPT')
  expect(codex.getAllByText('可用')).toHaveLength(2)
  expect(codex.getByText('隔离未验证，已关闭')).toBeTruthy()
  expect(codex.getByText('未运行')).toBeTruthy()
  fireEvent.click(agy.getByText('检测版本'))
  await agy.findByText('未找到 CLI')
  expect(agy.getByText('运行中')).toBeTruthy()
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['probe_runtime', { runtime: 'codex', metadata: false }],
    ['probe_runtime', { runtime: 'codex', metadata: true }],
    ['probe_runtime', { runtime: 'antigravity', metadata: false }],
  ])
})

it('drops old status and never echoes native errors after failure', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ cli: 'ready', version: '3.0.0' })
    .mockRejectedValueOnce(new Error('private details'))
  render(<Diagnostics />)
  fireEvent.click(screen.getByText('本机 AI 检测'))
  const client = within(screen.getByLabelText('Codex 检测'))
  fireEvent.click(client.getByText('检测版本'))
  await client.findByText('3.0.0')
  fireEvent.click(client.getByText('检测登录与额度'))
  await client.findByRole('alert')
  expect(client.queryByText('3.0.0')).toBeNull()
  expect(screen.queryByText(/private details/)).toBeNull()
})

it.each([
  ['ready', 'unsupported', '可用', '暂不支持'],
  ['unverified', 'ready', '隔离未验证，已关闭', '可用'],
  ['unverified', 'timeout', '隔离未验证，已关闭', '检测超时'],
])('renders chat %s independently of quota %s for the same CLI', async (chat, quota, chatText, quotaText) => {
  vi.mocked(invoke).mockResolvedValueOnce({ cli: 'ready', version: '1.0.0' })
    .mockResolvedValueOnce({ cli: 'ready', version: '1.0.0', transport: 'ready', login: 'chatgpt', chat, quota })
  render(<Diagnostics />)
  fireEvent.click(screen.getByText('本机 AI 检测'))
  const row = within(screen.getByLabelText('Codex 检测'))
  fireEvent.click(row.getByText('检测版本'))
  await row.findByText('1.0.0')
  fireEvent.click(row.getByText('检测登录与额度'))
  await row.findByText('ChatGPT')
  expect(row.getByText('查询额度').nextElementSibling?.textContent).toBe(quotaText)
  expect(row.getByText('文字对话').nextElementSibling?.textContent).toBe(chatText)
})

it('shows the desktop runtime and forgets the result only on a confirmed runtime change', async () => {
  const changed = vi.fn()
  const calls = vi.mocked(invoke)
  calls.mockResolvedValueOnce({ cli: 'ready', source: 'desktop', version: '0.172.1' })
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error('private local path'))
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
  render(<Diagnostics onSourceChange={changed} />)
  fireEvent.click(screen.getByText('本机 AI 检测'))
  const row = within(screen.getByLabelText('Codex 检测'))
  fireEvent.click(row.getByText('检测版本'))
  await row.findByText('桌面版内置')
  fireEvent.click(row.getByText('指定程序或恢复自动查找'))
  const choose = row.getByText('选择程序')
  await act(async () => { fireEvent.click(choose) })
  expect(row.getByText('0.172.1')).toBeTruthy()
  fireEvent.click(choose)
  await row.findByText(/未更改设置/)
  expect(row.queryByText(/private/)).toBeNull()
  expect(changed).not.toHaveBeenCalled()
  fireEvent.click(choose)
  await row.findByText(/已保存当前选择/)
  expect(row.queryByText('0.172.1')).toBeNull()
  expect(changed).toHaveBeenCalledExactlyOnceWith('codex')
  fireEvent.click(row.getByText('恢复自动查找'))
  await row.findByText(/已恢复自动查找/)
  expect(changed).toHaveBeenCalledTimes(2)
  expect(calls.mock.calls.slice(-2)).toEqual([
    ['choose_runtime', { runtime: 'codex', clear: false }],
    ['choose_runtime', { runtime: 'codex', clear: true }],
  ])
})

it('explains IDE quota support independently of ACP or chat', async () => {
  const base = { cli: 'ready', version: '1.5.29', source: 'desktop', transport: 'unsupported' }
  vi.mocked(invoke).mockResolvedValueOnce(base)
    .mockResolvedValueOnce({ ...base, quota: 'unsupported' })
    .mockResolvedValueOnce({ ...base, quota: 'ready' })
  render(<Diagnostics />)
  const agy = within(screen.getByLabelText('Antigravity 检测'))
  fireEvent.click(agy.getByText('检测版本'))
  await agy.findByText('IDE 配套程序')
  fireEvent.click(agy.getByText('检测登录与额度'))
  await agy.findByText(/登录方式无法通过 agy usage/)
  fireEvent.click(agy.getByText('检测登录与额度'))
  await agy.findByText(/已检测到模型组额度/)
  expect(agy.getByText('ACP').nextElementSibling?.textContent).toBe('暂不支持')
})

it('distinguishes a missing DSH plugin, a different provider and opt-in balance query', async () => {
  const base = { cli: 'ready', version: '1.2.3', source: 'desktop' }
  vi.mocked(invoke).mockResolvedValueOnce(base)
    .mockResolvedValueOnce({ ...base, quota: 'missing', dsh: { balancePlugin: false } })
    .mockResolvedValueOnce({ ...base, quota: 'unsupported', dsh: { balancePlugin: true, accountProvider: false } })
    .mockResolvedValueOnce({ ...base, quota: 'untested', dsh: { balancePlugin: true, accountProvider: true } })
  render(<Diagnostics dsh />)
  const dsh = within(screen.getByLabelText('DSH 检测'))
  fireEvent.click(dsh.getByText('检测版本'))
  await dsh.findByText('桌面版内置')
  for (const label of [/未安装余额插件/, /当前供应商不支持/, /「设置 → 对话设置」中授权查询余额/]) {
    fireEvent.click(dsh.getByText('检测预设与权限'))
    await dsh.findByText(label)
  }
  expect(vi.mocked(invoke).mock.calls.every(([method]) => method === 'probe_runtime')).toBe(true)
})

it('never upgrades ACP or usage to a verified login or a usable session', async () => {
  const base = { cli: 'ready', version: '1.5.29', transport: 'ready', quota: 'ready', login: 'unknown', chat: 'ready' }
  vi.mocked(invoke).mockResolvedValueOnce({ cli: 'ready', version: '1.5.29' }).mockResolvedValueOnce(base)
  render(<Diagnostics />)
  const row = within(screen.getByLabelText('Antigravity 检测'))
  fireEvent.click(row.getByText('检测版本'))
  await row.findByText('1.5.29')
  fireEvent.click(row.getByText('检测登录与额度'))
  await row.findByText(/均不能确认登录/)
  expect(row.getByText('查询额度').nextElementSibling?.textContent).toBe('可用')
  expect(row.getByText('CLI 登录').nextElementSibling?.textContent).toBe('未确认')
  expect(row.getByText('文字对话').nextElementSibling?.textContent).toContain('已关闭')
})
