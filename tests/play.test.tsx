// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import { defaults, type ProfileApi } from '../src/profiles/model'
import { playStep } from '../src/play/Paper'
import type { PetId } from '../src/preview/model'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function desktop() {
  const config = defaults()
  const state = { running: {}, autostart: false, fullscreen: false }
  const watch = vi.fn(async () => vi.fn())
  const profiles = {
    list: vi.fn(async () => config), visual: vi.fn(async () => config.pets[0]!),
    update: vi.fn<ProfileApi['update']>(async (id, _, patch) => {
      const pet = config.pets.find(p => p.id === id)!
      Object.assign(pet, patch, { revision: pet.revision + 1 })
      return structuredClone(config)
    }),
    recover: vi.fn(async () => config), watch,
  }
  const follow = {
    status: vi.fn(async () => state), watch,
    setAutostart: vi.fn(async (autostart: boolean) => ({ ...state, autostart })),
  }
  return {
    welcome: true,
    profiles, follow,
    show: vi.fn(async () => {}), drag: vi.fn(async () => {}),
    list: vi.fn<() => Promise<PetId[]>>(async () => []), watch,
  }
}

it('can skip welcome permanently, without persisting a profile or starting software', async () => {
  const host = desktop()
  const ui = render(<Workbench host={host} />)
  await screen.findByText('欢迎来到精灵小屋')
  fireEvent.change(screen.getByLabelText('小白出场'), { target: { value: 'resident' } })
  fireEvent.click(screen.getByText('跳过'))
  expect(screen.queryByRole('dialog')).toBeNull()
  ui.unmount()
  render(<Workbench host={host} />)
  await waitFor(() => expect(host.profiles.list).toHaveBeenCalledTimes(2))
  expect(screen.queryByText('跳过')).toBeNull()
  expect(host.profiles.update).not.toHaveBeenCalled()
  expect(host.follow.setAutostart).not.toHaveBeenCalled()
  expect(host.show).not.toHaveBeenCalled()
})

it('applies independent appearance and launch choices and only the explicit login option', async () => {
  const host = desktop()
  render(<Workbench host={host} />)
  await screen.findByText('欢迎来到精灵小屋')
  fireEvent.change(screen.getByLabelText('小白出场'), { target: { value: 'follow' } })
  fireEvent.change(screen.getByLabelText('星星出场'), { target: { value: 'resident' } })
  fireEvent.change(screen.getByLabelText('星星形象'), { target: { value: 'codex' } })
  fireEvent.click(screen.getByLabelText('登录时自动启动'))
  fireEvent.click(screen.getByText('进入小屋'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(host.profiles.update.mock.calls).toEqual([
    ['codex', 0, { mode: 'follow' }],
    ['antigravity', 0, { mode: 'resident', appearance: 'codex' }],
  ])
  expect(host.follow.setAutostart.mock.calls).toEqual([[true]])
})

it('keeps onboarding open if the OS denies autostart and retries it without resaving', async () => {
  const host = desktop()
  host.follow.setAutostart.mockRejectedValueOnce('denied')
  render(<Workbench host={host} />)
  await screen.findByText('进入小屋')
  fireEvent.change(screen.getByLabelText('小白出场'), { target: { value: 'resident' } })
  fireEvent.click(screen.getByLabelText('登录时自动启动'))
  fireEvent.click(screen.getByText('进入小屋'))
  await screen.findByText(/系统未确认登录启动/)
  fireEvent.click(screen.getByText('进入小屋'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(host.profiles.update).toHaveBeenCalledTimes(1)
  expect(host.follow.setAutostart).toHaveBeenCalledTimes(2)
})

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
it('plays two full rounds offline, then drops on a nap, cancellation or visibility loss', () => {
  vi.useFakeTimers()
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  const { container } = render(<Workbench />)
  const left = within(screen.getByRole('article', { name: '小白' }))
  const right = within(screen.getByRole('article', { name: '星星' }))
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByText('传纸团'))
    expect(left.getByText('接住！')).toBeTruthy()
    advance(320)
    expect(container.querySelector('.paper-ball.fly')).toBeTruthy()
    advance(680)
    expect(right.getByText('接到啦！')).toBeTruthy()
    advance(520)
    expect(right.getByText('还给你！')).toBeTruthy()
    advance(680)
    expect(left.getByText('接到啦！')).toBeTruthy()
    advance(700)
    expect(container.querySelector('.paper-ball')).toBeNull()
  }
  for (const cancel of [
    () => fireEvent.click(screen.getByText('取消传球')),
    () => fireEvent(document, new Event('visibilitychange')),
    () => fireEvent.click(right.getByText('打个盹')),
  ]) {
    fireEvent.click(screen.getByText('传纸团'))
    advance(320)
    cancel()
    expect(screen.getByText('纸团落地啦')).toBeTruthy()
    expect(container.querySelector('.paper-ball')).toBeNull()
    advance(900)
  }
  expect(screen.getByText('传纸团').hasAttribute('disabled')).toBe(true)
  expect(network).not.toHaveBeenCalled()
})

it('ends the round if an open receiving window disappears', async () => {
  const host = desktop()
  host.welcome = false
  host.list.mockResolvedValue(['codex', 'antigravity'])
  const { container } = render(<Workbench host={host} />)
  await screen.findAllByText('从桌面收起')
  fireEvent.click(screen.getByText('传纸团'))
  expect(container.querySelector('.paper-ball')).toBeTruthy()
  host.list.mockResolvedValue(['codex'])
  fireEvent(window, new Event('focus'))
  await screen.findByText('纸团落地啦')
  expect(container.querySelector('.paper-ball')).toBeNull()
  expect(host.show).not.toHaveBeenCalled()
})

it('ignores a late finish or duplicate start from another round', () => {
  const round = { id: 'new', stage: 'fly' as const, pair: 'ab', open: [] }
  expect(playStep(round, { type: 'tick', id: 'old' })).toBe(round)
  expect(playStep(round, { type: 'start', round: { ...round, id: 'old' } })).toBe(round)
})

it('defers a low quota reaction during play and resets the demo on rebinding', async () => {
  vi.useFakeTimers()
  render(<Workbench />)
  const white = within(screen.getByRole('article', { name: '小白' }))
  fireEvent.click(white.getByText('摸摸头'))
  fireEvent.click(white.getByText('模拟低额'))
  expect(white.getByText('再摸一下！')).toBeTruthy()
  expect(white.getByText('8%')).toBeTruthy()
  advance(2200)
  expect(white.getByText('只剩 8% 啦')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('设置小白'))
  fireEvent.change(screen.getByLabelText('对话程序'), { target: { value: 'antigravity' } })
  await act(async () => { fireEvent.click(screen.getByText('保存')) })
  const updated = within(screen.getByRole('article', { name: '小白' }))
  expect(updated.getByText('35%')).toBeTruthy()
  expect(updated.queryByText('只剩 8% 啦')).toBeNull()
})
