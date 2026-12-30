// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import { defaults } from '../src/profiles/model'
import { demoAction, openDemo, toggleDemoPet } from './demoHelpers'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const panel = () => screen.getByRole('tabpanel', { name: '动作演示' })
const order = () => within(panel()).getAllByRole('article').map(a => a.dataset.petId)
const disabled = (name: string) => within(panel()).getByRole('button', { name }).matches(':disabled')

it('uses the same ordered cast across actions and never transfers the demo after a roster change', async () => {
  const snapshot = defaults()
  snapshot.pets.push({ ...snapshot.pets[0]!, id: 'dsh', name: '小鲸', appearance: 'dsh' })
  let refresh = () => {}
  const host = {
    list: async () => [], watch: async () => () => {}, drag: vi.fn(), show: vi.fn(),
    profiles: {
      list: async () => structuredClone(snapshot),
      watch: async listener => { refresh = listener; return () => {} },
      update: vi.fn(), recover: vi.fn(), visual: vi.fn(),
    },
  } satisfies Desktop
  await act(async () => { render(<Workbench host={host} />) })
  expect(screen.queryByRole('button', { name: /摸摸头|传纸团|双宠小剧场|叫大家过来|抛纸团/ })).toBeNull()
  openDemo('小鲸', '星星')
  expect(order()).toEqual(['codex', 'dsh', 'antigravity'])
  expect(disabled('叫大家过来')).toBe(false)
  expect(disabled('双宠小剧场')).toBe(true)
  demoAction('比个心')
  expect(panel().querySelectorAll('.fairy-heart')).toHaveLength(3)
  demoAction('停止演示')
  expect(panel().querySelector('.fairy-heart')).toBeNull()
  demoAction('同步演示')
  expect(within(panel()).getAllByText('开心', { selector: '.bubble' })).toHaveLength(3)
  snapshot.pets.reverse()
  snapshot.rosterRevision++
  await act(async () => refresh())
  expect(order()).toEqual(['codex', 'dsh', 'antigravity'])
  snapshot.pets.splice(1, 1)
  snapshot.rosterRevision++
  await act(async () => refresh())
  expect(order()).toEqual(['codex', 'dsh'])
  expect(screen.queryByText('停止演示')).toBeNull()
  expect(disabled('双宠小剧场')).toBe(false)
  demoAction('击掌')
  const [first, second] = within(panel()).getAllByRole('article')
  expect(first!.textContent).toContain('工作完成啦！')
  expect(second!.textContent).toContain('做到了，击个掌！')
  demoAction('停止演示')
  demoAction('比个心')
  expect(disabled('传纸团')).toBe(true)
  snapshot.pets[0]!.enabled = false
  snapshot.rosterRevision++
  await act(async () => refresh())
  expect(order()).toEqual(['codex'])
  expect(panel().querySelector('.fairy-heart')).toBeNull()
  expect(disabled('抛纸团')).toBe(false)
  expect(host.drag).not.toHaveBeenCalled()
  expect(host.show).not.toHaveBeenCalled()
})

it('isolates naps and trial balances from the roster and clears them when hidden or leaving', () => {
  vi.useFakeTimers()
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  render(<Workbench />)
  openDemo()
  demoAction('模拟低额')
  demoAction('打个盹')
  expect(within(panel()).getByText('呼噜呼噜…')).toBeTruthy()
  expect(within(panel()).getByText('8%')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  const white = within(screen.getByRole('article', { name: '小白' }))
  expect(white.getByText('35%')).toBeTruthy()
  expect(white.queryByText('呼噜呼噜…')).toBeNull()
  openDemo()
  expect(disabled('抛纸团')).toBe(false)
  demoAction('模拟低额')
  hidden = true
  fireEvent(document, new Event('visibilitychange'))
  hidden = false
  fireEvent(document, new Event('visibilitychange'))
  expect(within(panel()).getByText('35%')).toBeTruthy()
  expect(disabled('抛纸团')).toBe(false)
})

it('requires consent for the selected cast and clears desktop cues when a linked pass is interrupted', async () => {
  const sent = vi.fn()
  vi.stubGlobal('BroadcastChannel', class {
    constructor(readonly name: string) {}
    postMessage(data: unknown) { if (this.name === 'ai-fairy:demo:v1') sent(data) }
    close() {}
  })
  const host = {
    list: async () => ['codex', 'antigravity'], watch: async () => () => {}, drag: vi.fn(), show: vi.fn(),
  } satisfies Desktop
  await act(async () => { render(<Workbench host={host} />) })
  vi.useFakeTimers()
  openDemo('星星')
  const linked = () => within(panel()).getByRole<HTMLInputElement>('checkbox', { name: '联动桌面' })
  expect(linked().checked).toBe(false)
  demoAction('传纸团')
  expect(sent).not.toHaveBeenCalled()
  demoAction('取消传球')
  act(() => vi.advanceTimersByTime(900))
  fireEvent.click(linked())
  expect(linked().checked).toBe(true)
  toggleDemoPet('星星')
  toggleDemoPet('星星')
  expect(linked().checked).toBe(false)
  fireEvent.click(linked())
  sent.mockClear()
  demoAction('传纸团')
  expect(sent.mock.calls.map(([signal]) => signal.cue)).toEqual(['check', 'check'])
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  act(() => vi.advanceTimersByTime(10_000))
  expect(sent.mock.calls.slice(2).map(([signal]) => [signal.pet, signal.cue]))
    .toEqual([['codex', 'clear'], ['antigravity', 'clear']])
  openDemo()
  expect(linked().checked).toBe(false)
  expect(disabled('传纸团')).toBe(false)
  expect(host.show).not.toHaveBeenCalled()
})

it('releases an isolated three-pet relay if an actor opts out or changes appearance', async () => {
  const snapshot = defaults()
  snapshot.pets.push({ ...snapshot.pets[0]!, id: 'dsh', name: '小鲸', appearance: 'dsh' })
  const sent = vi.fn()
  const sound = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.stubGlobal('BroadcastChannel', class {
    constructor(readonly name: string) {}
    postMessage(data: unknown) { if (this.name === 'ai-fairy:demo:v1') sent(data) }
    close() {}
  })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  let refresh = () => {}
  const host = {
    list: async () => snapshot.pets.map(p => p.id), watch: async () => () => {}, drag: vi.fn(), show: vi.fn(),
    profiles: {
      list: async () => structuredClone(snapshot),
      watch: async listener => { refresh = listener; return () => {} },
      update: vi.fn(), recover: vi.fn(), visual: vi.fn(),
    },
  } satisfies Desktop
  await act(async () => { render(<Workbench host={host} />) })
  openDemo('星星', '小鲸')
  await act(async () => {})
  vi.useFakeTimers()
  const stage = () => screen.queryByRole('dialog', { name: '星光接力' })
  const relay = () => {
    expect(order()).toEqual(['codex', 'antigravity', 'dsh'])
    demoAction('星光接力')
    act(() => vi.advanceTimersByTime(700))
    expect(stage()?.querySelectorAll('.score-prop')).toHaveLength(1)
  }
  relay()
  snapshot.pets[2]!.enabled = false
  snapshot.rosterRevision++
  await act(async () => refresh())
  expect(stage()).toBeNull()
  snapshot.pets[2]!.enabled = true
  snapshot.rosterRevision++
  await act(async () => refresh())
  expect(order()).toEqual(['codex', 'antigravity'])
  toggleDemoPet('小鲸')
  await act(async () => {})

  relay()
  snapshot.pets[1]!.appearance = 'codex'
  snapshot.rosterRevision++
  await act(async () => refresh())
  act(() => vi.advanceTimersByTime(10_000))
  expect(stage()).toBeNull()
  expect(document.querySelector('.score-prop')).toBeNull()
  expect(disabled('星光接力')).toBe(false)
  expect(sent).not.toHaveBeenCalled()
  expect(sound).not.toHaveBeenCalled()
  expect(host.profiles.update).not.toHaveBeenCalled()
  expect(host.drag).not.toHaveBeenCalled()
  expect(host.show).not.toHaveBeenCalled()
})

it('keeps an empty choice, cancels playback on tab exit and prevents replay while recording', () => {
  const ui = render(<Workbench />)
  openDemo()
  toggleDemoPet('小白')
  expect(disabled('开始演示')).toBe(true)
  expect(disabled('摸摸头')).toBe(true)
  expect(within(panel()).queryByRole('article')).toBeNull()
  toggleDemoPet('星星')
  demoAction('比个心')
  expect(panel().querySelectorAll('.fairy-heart')).toHaveLength(1)
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  openDemo()
  expect(order()).toEqual(['antigravity'])
  expect(panel().querySelector('.fairy-heart')).toBeNull()
  demoAction('开始演示')
  ui.rerender(<Workbench recording />)
  expect(disabled('开始演示')).toBe(true)
  expect(screen.queryByText('停止演示')).toBeNull()
  ui.rerender(<Workbench />)
  expect(disabled('开始演示')).toBe(false)
  expect(screen.queryByText('停止演示')).toBeNull()
})
