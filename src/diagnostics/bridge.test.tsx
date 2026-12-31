// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Channel } from '@tauri-apps/api/core'
import { emit } from '@tauri-apps/api/event'
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../App'
import type { ChatRequest } from '../panels/chat/api'

beforeEach(() => {
  vi.stubGlobal('isTauri', true)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  clearMocks()
  vi.unstubAllGlobals()
})

it('uses independent Tauri channels and keeps the floating-window command free of routing data', async () => {
  const invoke = vi.fn()
  mockIPC(invoke, { shouldMockEvents: true })
  const { desktop } = await import('../desktop')
  const target = { petId: 'codex' as const, generation: 9, runtime: 'antigravity' as const, accountRef: null }
  const first = { ...target, requestId: 'a' } satisfies ChatRequest
  const second = { ...first, requestId: 'b', petId: 'antigravity' as const }
  const a = vi.fn()
  const b = vi.fn()
  await desktop!.openChat!()
  invoke.mockResolvedValueOnce({ batches: 1, fault: null }).mockResolvedValueOnce({ batches: 1, fault: null })
  const one = desktop!.chat!.send(first, '一', a)
  const two = desktop!.chat!.send(second, '二', b)
  const firstStream: Channel<string[]> = invoke.mock.calls[1]![1].stream
  const secondStream: Channel<string[]> = invoke.mock.calls[2]![1].stream
  secondStream.onmessage(['B'])
  await two
  firstStream.onmessage(['A', '尾'])
  await one
  firstStream.onmessage(['late'])
  expect(a.mock.calls).toEqual([['A'], ['尾']])
  expect(b.mock.calls).toEqual([['B']])
  await desktop!.chat!.cancel(first)
  await desktop!.chat!.reset(target)
  const walletOwner = 'pet-' + 'a'.repeat(32)
  await desktop!.quota!.read('dsh', walletOwner)
  await desktop!.openOfficial!('antigravity')
  expect(invoke.mock.calls).toEqual([
    ['open_pet_chat', {}],
    ['send_chat', { request: first, text: '一', stream: firstStream }],
    ['send_chat', { request: second, text: '二', stream: secondStream }],
    ['cancel_chat', { request: first }], ['reset_chat', { target }],
    ['read_quota', { runtime: 'dsh', petId: walletOwner }],
    ['open_official_app', { runtime: 'antigravity' }],
  ])
  expect(invoke.mock.calls.some(([cmd]) => cmd === 'watch_quota')).toBe(false)
})

it('opens the selected pet from a native event, requiring explicit user actions for diagnostics or launch', async () => {
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === 'desktop_status') return { mode: 'desktop', canPosition: true, tray: true }
    if (cmd === 'list_visible_pets') return []
    if (cmd === 'quota_listen') return 17
    if (cmd === 'calendar_open') return { book: { revision: 0, plans: [] }, imported: false }
    if (cmd === 'probe_runtime') return { cli: 'ready', chat: 'ready', login: 'apiKey', version: '1' }
  })
  mockIPC(invoke, { shouldMockEvents: true })
  const { desktop } = await import('../desktop')
  mockWindows('main')
  render(<Workbench host={{ ...desktop!, welcome: false, profiles: undefined, follow: undefined }} />)
  await act(async () => emit('open-chat', 'invalid'))
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => emit('open-chat', 'antigravity'))
  expect(screen.getByLabelText('写给星星')).toBeTruthy()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(['desktop_status', 'quota_listen', 'list_visible_pets']))
  expect(invoke).toHaveBeenCalledWith('calendar_open', { legacy: null })
  expect(invoke.mock.calls.some(([name]) => name === 'read_quota' || name === 'calendar_watch')).toBe(false)
  await act(async () => { fireEvent.click(screen.getByText('打开原应用')) })
  expect(invoke).toHaveBeenCalledWith('open_official_app', { runtime: 'antigravity' })
  fireEvent.click(screen.getByText('重新检测'))
  expect(screen.getByRole('tab', { name: '对话设置', selected: true })).toBeTruthy()
  const row = within(screen.getByLabelText('Antigravity 检测'))
  expect(document.activeElement).toBe(row.getByText('检测版本'))
  expect(invoke).not.toHaveBeenCalledWith('probe_runtime', expect.anything())
  await act(async () => { fireEvent.click(row.getByText('检测版本')) })
  await act(async () => { fireEvent.click(row.getByText('检测登录与额度')) })
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(screen.getByLabelText('和星星聊天'))
  fireEvent.change(screen.getByLabelText('写给星星'), { target: { value: '未授权' } })
  expect(screen.getByText('发送').hasAttribute('disabled')).toBe(true)
  expect(invoke).not.toHaveBeenCalledWith('send_chat', expect.anything())
})
