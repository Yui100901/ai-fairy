// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import { ChatPanel } from '../src/panels/chat/ChatPanel'
import type { Builtin } from '../src/preview/model'
import { defaults } from '../src/profiles/model'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(cleanup)

async function mount() {
  let changed = () => {}
  const state = { autostart: false, fullscreen: false, quiet: false, running: {},
    custom: { codex: false, antigravity: false, dsh: false } }
  const snapshot = () => ({ ...state, custom: { ...state.custom } })
  const follow = {
    status: vi.fn(async () => snapshot()),
    setAutostart: vi.fn(async () => snapshot()),
    watch: vi.fn(async (listener: () => void) => { changed = listener; return vi.fn() }),
    setQuiet: vi.fn(async (enabled: boolean) => {
      state.quiet = enabled
      return snapshot()
    }),
    setExecutable: vi.fn(async (app: Builtin, clear: boolean) => {
      state.custom[app] = !clear
      return snapshot()
    }),
  }
  const profiles = {
    list: vi.fn(async () => defaults()), visual: vi.fn(), watch: vi.fn(async () => vi.fn()),
    update: vi.fn(), recover: vi.fn(),
  }
  const host = {
    follow, profiles, list: vi.fn(async () => []), watch: vi.fn(async () => vi.fn()),
    show: vi.fn(), drag: vi.fn(), quota: { read: vi.fn() },
  } satisfies Desktop
  render(<Workbench host={host} />)
  await waitFor(() => expect(screen.getByLabelText('设置小白').hasAttribute('disabled')).toBe(false))
  return { follow, profiles, tray: (quiet: boolean) => act(async () => { state.quiet = quiet; changed() }) }
}

it('selects by application only and keeps private native failures out of the draft', async () => {
  const { follow, profiles } = await mount()
  fireEvent.click(screen.getByLabelText('设置小白'))
  expect(screen.getByRole('tab', { name: '基础设置', selected: true })).toBeTruthy()
  fireEvent.click(screen.getByLabelText('关联启动'))
  expect(screen.queryByRole('button', { name: '选择桌面主程序' })).toBeNull()
  fireEvent.click(screen.getByLabelText('关闭设置'))
  fireEvent.click(screen.getByRole('tab', { name: '通用设置' }))
  expect(screen.getByText('Codex · 自动识别安装位置')).toBeTruthy()
  const select = screen.getByText('选择桌面主程序')
  follow.setExecutable.mockRejectedValueOnce('private-install-path')
  fireEvent.click(select)
  await screen.findByText(/无法设置跟随程序/)
  expect(document.body.textContent).not.toContain('private-install-path')
  fireEvent.click(select)
  await screen.findByText('Codex · 已指定主程序')
  fireEvent.click(screen.getByText('恢复自动识别'))
  await screen.findByText('Codex · 自动识别安装位置')
  fireEvent.change(screen.getByLabelText('设置跟随程序路径'), { target: { value: 'antigravity' } })
  fireEvent.click(select)
  await screen.findByText('Antigravity · 已指定主程序')
  fireEvent.change(screen.getByLabelText('设置跟随程序路径'), { target: { value: 'dsh' } })
  fireEvent.click(select)
  await screen.findByText('DSH · 已指定主程序')
  expect(follow.setExecutable.mock.calls).toEqual([
    ['codex', false], ['codex', false], ['codex', true], ['antigravity', false], ['dsh', false],
  ])
  expect(profiles.update).not.toHaveBeenCalled()
})

it('reflects tray mute without echo, allows manual chat and rolls back rejected changes', async () => {
  const { follow, tray } = await mount()
  fireEvent.click(screen.getByRole('tab', { name: '提醒与状态' }))
  const box = screen.getByLabelText('本次勿扰') as HTMLInputElement
  await tray(true)
  expect(box.checked).toBe(true)
  expect(follow.setQuiet).not.toHaveBeenCalled()
  follow.status.mockRejectedValueOnce('offline')
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(box.checked).toBe(true)
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(screen.getByLabelText('和小白聊天'))
  fireEvent.click(screen.getByText('离线演示'))
  fireEvent.change(screen.getByLabelText('写给小白'), { target: { value: '继续' } })
  expect(screen.getByText('模拟发送').hasAttribute('disabled')).toBe(false)
  fireEvent.click(screen.getByLabelText('关闭对话'))
  fireEvent.click(screen.getByRole('tab', { name: '提醒与状态' }))
  fireEvent.click(box)
  // The tray request starts before React applies native confirmation.
  await waitFor(() => expect(box.checked).toBe(false))
  expect(follow.setQuiet).toHaveBeenCalledWith(false)
  follow.setQuiet.mockRejectedValueOnce('offline')
  fireEvent.click(box)
  expect((await screen.findByRole('alert')).textContent).toContain('未能同步本次勿扰')
  expect(box.checked).toBe(false)
})

it('does not disable a deliberate microphone hold during quiet mode', async () => {
  const finish = vi.fn(async () => '本地转写')
  const start = vi.fn(async () => ({ finish }))
  render(<ChatPanel quiet pets={defaults().pets} voice={{ start }}
    focus={{ petId: 'codex', serial: 1 }} onClose={vi.fn()} />)
  await act(async () => { fireEvent.pointerDown(screen.getByText('按住说话'), { button: 0, pointerId: 7 }) })
  await act(async () => { fireEvent.pointerUp(window, { pointerId: 7 }) })
  expect(start).toHaveBeenCalledOnce()
  expect((screen.getByLabelText('写给小白') as HTMLTextAreaElement).value).toBe('本地转写')
})
