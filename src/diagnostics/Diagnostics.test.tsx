// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  const version = { cli: 'ready', version: '1.2.3', chat: 'unverified', quota: 'untested' }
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
  await codex.findByText('1.2.3')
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
    .mockResolvedValueOnce({ cli: 'ready', version: '1.0.0', login: 'chatgpt', chat, quota })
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
