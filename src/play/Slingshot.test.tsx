// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../App'
import { defaults } from '../profiles/model'
import { Slingshot } from './Slingshot'
import { field, launch, localPoint, maxPull, pointAt, pull, rest } from './throw'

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

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
function fixture() {
  const props = { pets: defaults().pets, open: ['codex'], close: vi.fn() }
  const view = render(<Slingshot {...props} />)
  const button = screen.getByLabelText('纸团')
  const board = button.parentElement!
  board.getBoundingClientRect = () => new DOMRect(10, 10, 300, 130)
  button.setPointerCapture = vi.fn()
  button.hasPointerCapture = () => true
  button.releasePointerCapture = vi.fn()
  const drag = (type: string, x: number, pointerId = 42) => fireEvent(button,
    new PointerEvent('pointer' + type, { bubbles: true, clientX: x / 2 + 10, clientY: 102, pointerId }))
  return { props, view, button, board, drag }
}

it('rescales the board, reverses a draw, caps its force and bounds the complete arc', () => {
  expect(localPoint(new DOMRect(10, 10, 300, 130), 85, 102)).toEqual(rest)
  expect(localPoint(new DOMRect(), 0, 0)).toBeUndefined()
  expect(launch(rest, { x: -2, y: 1 })).toBeUndefined()
  expect(pull(rest, { x: 1e4, y: rest.y }).x).toBe(maxPull)
  const shot = (x: number, y = 0) => launch(rest, { x, y })!
  expect(shot(-80).velocity.x).toBeGreaterThan(0)
  expect(shot(80).velocity.x).toBeLessThan(0)
  expect(shot(-80).caught).toBe(true)
  expect(shot(-40).caught).toBe(false)
  expect(shot(-200)).toEqual(shot(-maxPull))
  expect(pointAt(shot(-60), 8).x).toBeGreaterThan(pointAt(shot(-40), 8).x)
  for (const arc of [shot(-120), shot(100), shot(0, 100), shot(-30, 60)]) {
    for (const t of [-1, 0, .3, .51, .8, 1, 2]) {
      const { x, y } = pointAt(arc, t)
      expect(x).toBeGreaterThanOrEqual(21.99)
      expect(x).toBeLessThanOrEqual(field.width - 21.99)
      expect(y).toBeGreaterThanOrEqual(21.99)
      expect(y).toBeLessThanOrEqual(rest.y + .01)
    }
  }
})

it('catches a well aimed paper, resets, then recovers a miss off the side', () => {
  const { board, button, drag } = fixture()
  drag('down', 150)
  drag('move', 72)
  expect(board.querySelectorAll('.sling-guide')).toHaveLength(5)
  drag('up', 72, 43)
  expect(board.dataset.phase).toBe('pull')
  drag('up', 72)
  expect(board.dataset.phase).toBe('flight')
  expect(button.releasePointerCapture).toHaveBeenCalledWith(42)
  advance(900)
  expect(screen.getByText('小白接到啦！')).toBeTruthy()
  advance(1200)
  drag('down', 150)
  drag('up', 600)
  advance(320)
  expect(board.dataset.phase).toBe('miss')
  advance(1200)
  expect(board.dataset.phase).toBe('ready')
  expect(vi.getTimerCount()).toBe(0)
})

it('steals the ball at its current position and retires the original catch callback', () => {
  const { board, button, drag } = fixture()
  fireEvent.click(screen.getByText('试投一次'))
  advance(400)
  const before = parseFloat(button.style.left)
  expect(before).toBeGreaterThan(40)
  drag('down', 306)
  advance(1100)
  expect(board.dataset.phase).toBe('pull')
  expect(parseFloat(button.style.left)).toBeCloseTo(before)
  drag('up', 390)
  advance(1100)
  expect(board.dataset.phase).toBe('miss')
  expect(screen.queryByText('小白接到啦！')).toBeNull()
})

it('clears the pointer and all frame callbacks on cancel, blur, target recall, disappearance or close', () => {
  const { props, view, board, button, drag } = fixture()
  drag('down', 150)
  drag('cancel', 150)
  expect(board.dataset.phase).toBe('ready')
  drag('down', 150)
  fireEvent(window, new Event('blur'))
  expect(button.releasePointerCapture).toHaveBeenCalledTimes(2)
  for (const interrupt of [
    () => fireEvent(window, new Event('blur')),
    () => fireEvent.click(screen.getByText('收回纸团')),
  ]) {
    fireEvent.click(screen.getByText('试投一次'))
    advance(290)
    interrupt()
    expect(board.dataset.phase).toBe('ready')
    expect(button.style.left).toBe('25%')
    expect(vi.getTimerCount()).toBe(0)
  }
  drag('down', 150)
  view.rerender(<Slingshot {...props} open={[]} />)
  expect(button.releasePointerCapture).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByText('试投一次'))
  advance(120)
  view.rerender(<Slingshot {...props} pets={props.pets.slice(1)} />)
  expect(screen.queryByLabelText('纸团')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  fireEvent.change(screen.getByLabelText('接球搭档'), { target: { value: 'antigravity' } })
  fireEvent.click(screen.getByText('试投一次'))
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('respects reduced motion without a flight clock and leaves automatic passes intact', () => {
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  render(<Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: '互动与旅行' }))
  fireEvent.click(screen.getByText('抛纸团'))
  fireEvent.click(screen.getByText('试投一次'))
  expect(screen.getByText('小白接到啦！')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('关闭抛纸团'))
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(screen.getByText('传纸团'))
  advance(320)
  expect(document.querySelector('.paper-ball.fly')).toBeTruthy()
  expect(network).not.toHaveBeenCalled()
})
