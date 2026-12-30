// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo } from './demoHelpers'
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
  openDemo('星星')
  const left = within(screen.getByRole('article', { name: '小白' }))
  const right = within(screen.getByRole('article', { name: '星星' }))
  for (let i = 0; i < 2; i++) {
    demoAction('传纸团')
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
    () => demoAction('取消传球'),
    () => fireEvent(document, new Event('visibilitychange')),
    () => demoAction('打个盹'),
  ]) {
    demoAction('传纸团')
    advance(320)
    cancel()
    expect(screen.getByText('纸团落地啦')).toBeTruthy()
    expect(container.querySelector('.paper-ball')).toBeNull()
    advance(900)
  }
  expect(screen.getByRole('button', { name: '传纸团' }).hasAttribute('disabled')).toBe(true)
  expect(network).not.toHaveBeenCalled()
})

it('ends the round if an open receiving window disappears', async () => {
  const host = desktop()
  host.welcome = false
  host.list.mockResolvedValue(['codex', 'antigravity'])
  const { container } = render(<Workbench host={host} />)
  await screen.findAllByText('从桌面收起')
  openDemo('星星')
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  demoAction('传纸团')
  expect(container.querySelector('.paper-ball')).toBeTruthy()
  host.list.mockResolvedValue(['codex'])
  fireEvent(window, new Event('focus'))
  await screen.findByText('纸团落地啦')
  expect(container.querySelector('.paper-ball')).toBeNull()
  expect(host.show).not.toHaveBeenCalled()
})

it('ignores a late finish or duplicate start from another round', () => {
  const round = { id: 'new', stage: 'fly' as const, pair: 'ab', open: [], participants: ['a', 'b'] as [string, string] }
  expect(playStep(round, { type: 'tick', id: 'old' })).toBe(round)
  expect(playStep(round, { type: 'start', round: { ...round, id: 'old' } })).toBe(round)
})

it('defers a low quota reaction during play and resets the demo on rebinding', async () => {
  vi.useFakeTimers()
  render(<Workbench />)
  openDemo()
  const white = within(screen.getByRole('article', { name: '小白' }))
  demoAction('摸摸头')
  demoAction('模拟低额')
  expect(white.getByText('再摸一下！')).toBeTruthy()
  expect(white.getByText('8%')).toBeTruthy()
  advance(2200)
  expect(white.getByText('只剩 8% 啦')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(screen.getByLabelText('设置小白'))
  fireEvent.click(screen.getByRole('tab', { name: '模型' }))
  fireEvent.change(screen.getByLabelText('对话程序'), { target: { value: 'antigravity' } })
  await act(async () => { fireEvent.click(screen.getByText('保存')) })
  openDemo()
  const updated = within(screen.getByRole('article', { name: '小白' }))
  expect(updated.getByText('35%')).toBeTruthy()
  expect(updated.queryByText('只剩 8% 啦')).toBeNull()
})

it('aims at the two playing cards after resize, independently of other room content', () => {
  vi.useFakeTimers()
  const { container } = render(<Workbench />)
  openDemo('星星')
  const room = screen.getByRole('tabpanel', { name: '动作演示' }).querySelector<HTMLElement>('.room')!
  const [a, b] = room.querySelectorAll<HTMLElement>('.card .touch')
  room.getBoundingClientRect = () => new DOMRect(20, 90, 960, 450)
  a!.getBoundingClientRect = () => new DOMRect(85, 136, 180, 180)
  b!.getBoundingClientRect = () => new DOMRect(410, 136, 180, 180)
  demoAction('传纸团')
  const ball = container.querySelector<HTMLElement>('.paper-ball')!
  const coord = (key: string) => parseFloat(ball.style.getPropertyValue('--' + key))
  expect(coord('from-x')).toBeCloseTo(191)
  expect(coord('to-x')).toBeCloseTo(444)
  expect(coord('to-y')).toBeCloseTo(154)
  b!.getBoundingClientRect = () => new DOMRect(85, 520, 180, 180)
  fireEvent(window, new Event('resize'))
  expect(coord('from-x')).toBeCloseTo(coord('to-x'))
  expect(coord('to-y')).toBeCloseTo(538)
})

it('finishes the offline welcome, plays twice, and never sends an end cue to a late window', async () => {
  const host = desktop()
  host.list.mockResolvedValue(['codex'])
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  const post = vi.fn()
  vi.stubGlobal('BroadcastChannel', class {
    constructor(readonly name: string) {}
    postMessage(data: unknown) { if (this.name === 'ai-fairy:demo:v1') post(data) }
    close() {}
  })
  const { container } = render(<Workbench host={host} />)
  await screen.findByText('欢迎来到精灵小屋')
  fireEvent.click(screen.getByText('跳过'))
  await screen.findByText('从桌面收起')
  openDemo('星星')
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  vi.useFakeTimers()
  for (let i = 0; i < 2; i++) {
    demoAction('传纸团')
    if (i === 0) {
      host.list.mockResolvedValue(['codex', 'antigravity'])
      await act(async () => { window.dispatchEvent(new Event('focus')) })
    }
    for (const dt of [320, 680, 520, 680, 700]) advance(dt)
    expect(container.querySelector('.paper-ball')).toBeNull()
  }
  const messages = post.mock.calls.map(([signal]) => signal)
  // The initial missing actor never gets a partial command. The new
  // pair is checked only on the second play. Neither window responds.
  expect(messages.filter(m => m.cue === 'check').map(m => m.pet)).toEqual(['codex', 'antigravity'])
  expect(messages.filter(m => m.cue === 'show')).toEqual([])
  expect(messages.filter(m => m.cue === 'clear').map(m => m.pet)).toEqual(['codex', 'antigravity'])
  expect(screen.getAllByText(/小窗无响应/)).toHaveLength(2)
  expect(network).not.toHaveBeenCalled()
})
