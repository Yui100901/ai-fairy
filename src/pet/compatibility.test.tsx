// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { pets } from '../preview/model'
import { FloatingPet } from './FloatingPet'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

function desktop() {
  return {
    list: async () => [],
    watch: async () => () => {},
    show: vi.fn(async () => {}),
    drag: vi.fn(async () => {}),
    interaction: vi.fn(async (_active: boolean) => {}),
    petControl: vi.fn(async (_action: string) => {}),
  } satisfies Desktop
}

it('A18 offers local management without a tray and asks before quitting both pets', async () => {
  const host = {
    ...desktop(),
    status: async () => ({ tray: false, mode: 'desktop' as const, canPosition: true }),
  }
  render(<FloatingPet host={host} pet={pets[0]} />)
  await act(async () => {})
  const open = () => {
    fireEvent.contextMenu(screen.getByRole('main'))
    fireEvent.click(screen.getByText('桌面管理'))
  }
  open()
  expect(screen.getByText('桌面管理 · 无托盘')).toBeTruthy()
  expect(host.interaction).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByText('打开小屋'))
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  open()
  fireEvent.click(screen.getByText('找回精灵'))
  open()
  fireEvent.click(screen.getByText('完全退出'))
  fireEvent.click(screen.getByText('返回'))
  fireEvent.click(screen.getByText('完全退出'))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByText('确认退出')).toBeNull()
  expect(host.petControl.mock.calls).toEqual([['settings'], ['recall']])
  open()
  fireEvent.click(screen.getByText('完全退出'))
  fireEvent.click(screen.getByText('确认退出'))
  expect(host.petControl.mock.calls).toEqual([['settings'], ['recall'], ['quit']])
  expect(host.show).not.toHaveBeenCalled()
})

it.each([
  ['wayland', 'Wayland · 拖动标题栏', '唤起精灵'],
  ['uncomposited', 'X11 · 普通窗口', '找回精灵'],
  ['compatibility', '兼容模式 · 普通窗口', '找回精灵'],
] as const)('A18 keeps ordinary controls and avoids hit maps in %s mode', async (mode, hint, label) => {
  window.history.replaceState(null, '', '/?pet=codex&compat=1')
  const host = {
    ...desktop(),
    setMask: vi.fn(async () => {}),
    status: async () => ({ tray: false, mode, canPosition: mode !== 'wayland' }),
  }
  render(<FloatingPet host={host} pet={pets[0]} />)
  await act(async () => {})
  expect(screen.getByRole('status').textContent).toBe(hint)
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.click(screen.getByText('桌面管理'))
  fireEvent.click(screen.getByText(label))
  expect(host.petControl).toHaveBeenCalledWith('recall')
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.click(screen.getByText('吃零食'))
  expect(screen.getByText('真好吃！')).toBeTruthy()
  expect(host.setMask).not.toHaveBeenCalled()
})

it('routes the recording lock to its own pet, discards stale play and unlocks on timeout', () => {
  vi.useFakeTimers()
  const channels = new Set<Bus>()
  class Bus {
    onmessage?: (ev: MessageEvent) => void
    postMessage() {}
    constructor(readonly name: string) { channels.add(this) }
    close() { channels.delete(this) }
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  const view = render(<FloatingPet host={desktop()} pet={pets[0]} />)
  const channel = [...channels].find(c => c.name === 'ai-fairy:recording:v1')!
  const signal = (id: string, recording: unknown) => act(() => {
    channel.onmessage!(new MessageEvent('message', { data: { id, recording } }))
  })
  fireEvent.contextMenu(screen.getByRole('main'))
  signal('antigravity', true)
  signal('codex', 'true')
  expect(screen.getByText('抛球')).toBeTruthy()
  signal('codex', true)
  expect(screen.queryByText('抛球')).toBeNull()
  expect(screen.getByText('聆听中…')).toBeTruthy()
  signal('antigravity', false)
  expect(screen.getByLabelText('摸摸小白的头').hasAttribute('disabled')).toBe(true)
  signal('codex', false)
  expect(screen.queryByText('聆听中…')).toBeNull()
  signal('codex', true)
  act(() => vi.advanceTimersByTime(65_000))
  expect(screen.getByLabelText('摸摸小白的头').hasAttribute('disabled')).toBe(false)
  view.unmount()
  expect(channels.size).toBe(0)
})
