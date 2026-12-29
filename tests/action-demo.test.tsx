// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import { defaults } from '../src/profiles/model'
import { demoAction, openDemo, toggleDemoPet } from './demoHelpers'

afterEach(cleanup)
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
