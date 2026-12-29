// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../App'
import { defaults, type Profile } from '../profiles/model'
import { Gathering } from './Gathering'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const click = (name: string) => fireEvent.click(screen.getByText(name))
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
function friends(): Profile[] {
  const pets = defaults().pets
  return [...pets, { ...pets[0]!, id: 'dsh', appearance: 'dsh', name: '小鲸' }]
}

it('opens an offline gathering from home, excludes busy guests, closes for recording and preserves paper', () => {
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  const view = render(<Workbench />)
  fireEvent.click(within(screen.getByRole('article', { name: '小白' })).getByText('打个盹'))
  fireEvent.click(screen.getByRole('tab', { name: '互动与旅行' }))
  click('叫大家过来')
  expect(screen.getByText('围坐开饭').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText('关闭小屋聚会'))
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  click('叫醒')
  fireEvent.click(screen.getByRole('tab', { name: '互动与旅行' }))
  click('叫大家过来')
  click('围坐开饭')
  expect(screen.getByText('传纸团').hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('group', { name: '围坐开饭' }).querySelectorAll('canvas')).toHaveLength(2)
  view.rerender(<Workbench recording />)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(<Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  click('传纸团')
  expect(screen.getByText('叫大家过来').hasAttribute('disabled')).toBe(true)
  expect(network).not.toHaveBeenCalled()
})

it('counts independent identities, keeps two after recall, ends below two and can reorganize', () => {
  const pets = friends()
  pets[0]!.group = { copies: [1, 1], mode: 'sync' }
  const props = { pets, open: pets.map(p => p.id), close: vi.fn() }
  const ui = render(<Gathering {...props} />)
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  click('轮流表演')
  expect(screen.getByText('小白 · 我先来！')).toBeTruthy()
  advance(1800)
  expect(screen.getByText('星星 · 看我的！')).toBeTruthy()
  ui.rerender(<Gathering {...props} open={['codex', 'antigravity']} />)
  expect(ui.container.querySelectorAll('canvas')).toHaveLength(2)
  ui.rerender(<Gathering {...props} pets={pets.map(p => ({ ...p, enabled: p.id !== 'codex' }))} />)
  expect(screen.queryByText('结束聚会')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  expect(screen.getByText('围坐开饭').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText('小鲸'))
  click('围坐开饭')
  advance(11_000)
  expect(screen.queryByText('结束聚会')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('only removes a dragged guest on a matching outside release, never a cancelled drag', () => {
  const ui = render(<Gathering pets={friends()} open={[]} close={vi.fn()} />)
  click('围坐开饭')
  const seat = screen.getByTitle('拖走小白')
  seat.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 500, 290)
  seat.setPointerCapture = vi.fn()
  const drag = (type: string, pointerId = 1) =>
    fireEvent(seat, new PointerEvent('pointer' + type, { pointerId, bubbles: true, clientX: type === 'down' ? 80 : 590 }))
  drag('down')
  drag('move')
  drag('up', 2)
  expect(seat.style.transform).toContain('510px')
  drag('cancel')
  expect(seat.style.transform).toBe('')
  drag('up')
  expect(ui.container.querySelectorAll('canvas')).toHaveLength(3)
  drag('down')
  drag('up')
  expect(ui.container.querySelectorAll('canvas')).toHaveLength(2)
  click('结束聚会')
  expect(vi.getTimerCount()).toBe(0)
})

it('stops the clock on pause, system or app reduced motion and closes when hidden', () => {
  const prefs = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => prefs)
  const props = { pets: friends(), open: [], close: vi.fn() }
  const ui = render(<Gathering {...props} />)
  click('轮流表演')
  click('暂停聚会')
  expect(vi.getTimerCount()).toBe(0)
  click('继续聚会')
  advance(1800)
  ui.rerender(<Gathering {...props} reduced />)
  expect(vi.getTimerCount()).toBe(0)
  click('下一拍')
  expect(screen.getByText('小鲸 · 跟上节拍')).toBeTruthy()
  ui.rerender(<Gathering {...props} />)
  prefs.matches = true
  act(() => { prefs.dispatchEvent(new Event('change')) })
  expect(vi.getTimerCount()).toBe(0)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(props.close).toHaveBeenCalledTimes(1)
})
