// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canvasFrame, setFrame } from '../appearance/frame'
import { pets } from '../preview/model'
import { FloatingPet } from './FloatingPet'
import { strokes } from './caress'

vi.mock('../appearance/drawFairy', () => ({ drawFairy: vi.fn() }))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function route() {
  const tracker = strokes()
  return (x: number | null, now: number, zone: 'head' | 'body' = 'head', width = 160, y = 0) =>
    tracker.feed(x == null ? null : { x, y, width, zone }, now)
}

it('requires both legs in one solid region, scales distance and rejects stale points and jitter', () => {
  for (const interrupt of [
    (f: ReturnType<typeof route>) => f(null, 200),
    (f: ReturnType<typeof route>) => f(35, 200, 'body'),
    (f: ReturnType<typeof route>) => f(35, 200, 'head', 300),
  ]) {
    const f = route()
    f(10, 0)
    f(35, 100)
    expect(interrupt(f)).toBeUndefined()
    expect(f(10, 300)).toBeUndefined()
  }
  const f = route()
  for (const x of [10, 12, 11, 14, 10, 16, 24, 27, 30])
    expect(f(x, x)).toBeUndefined()
  expect(f(30, 150, 'head', 160, 9)).toBeUndefined()
  expect(f(10, 1300)).toBeUndefined()
  expect(f(30, 1400)).toBeUndefined()
  expect(f(10, 1500)).toBe('pat')
  const big = route()
  big(10, 0, 'head', 400)
  big(20, 50, 'head', 400)
  expect(big(10, 100, 'head', 400)).toBeUndefined()
})

it('cools down across regions without sharing the delay with another pet', () => {
  const a = route(), b = route()
  function rub(f: typeof a, at: number, zone: 'head' | 'body') {
    f(50, at, zone)
    f(80, at + 100, zone)
    return f(65, at + 200, zone)
  }
  expect(rub(a, 0, 'head')).toBe('pat')
  expect(rub(a, 400, 'body')).toBeUndefined()
  expect(rub(b, 400, 'body')).toBe('tickle')
  expect(rub(a, 1800, 'body')).toBe('tickle')
})

function surface() {
  const host = {
    list: vi.fn(async () => []), watch: vi.fn(async () => vi.fn()), show: vi.fn(async () => {}),
    drag: vi.fn(async () => {}), interaction: vi.fn(async () => {}),
    attention: { gaze: false, flee: false, typing: false, escape: false, caress: true },
    openChat: vi.fn(async () => {}),
  }
  const props = { pet: pets[0], host }
  const view = render(<FloatingPet {...props} />)
  const button = screen.getByLabelText('摸摸小白的头')
  const canvas = button.querySelector('canvas')!
  const pixel = vi.fn(() => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }))
  const context = { getImageData: pixel } as unknown as CanvasRenderingContext2D
  const ready = () => setFrame(canvas, canvasFrame(canvas, context))
  ready()
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 160))
  const mouse = { pointerId: 2, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0 }
  const move = (x: number, y = 50, buttons = 0) => fireEvent.pointerMove(button, {
    ...mouse, clientX: x, clientY: y, buttons,
  })
  return { mouse, button, host, move, pixel, ready, refresh(recording = false) {
    view.rerender(<FloatingPet {...props} recording={recording} />)
  } }
}

it('resets on a press, leave, transparent pixel or revocation and never displaces chat', () => {
  const { mouse, button, host, move, pixel, ready, refresh } = surface()
  move(40)
  move(60)
  fireEvent.pointerLeave(button)
  move(40)
  move(60)
  fireEvent.pointerDown(button, { ...mouse, clientX: 60, clientY: 50, buttons: 1 })
  fireEvent.pointerUp(button, { ...mouse, clientX: 60, clientY: 50 })
  move(40)
  move(60)
  pixel.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 0) })
  move(40)
  move(60)
  host.attention.caress = false
  refresh()
  pixel.mockClear()
  move(40)
  move(60)
  move(40)
  expect(pixel).not.toHaveBeenCalled()
  host.attention.caress = true
  refresh()
  move(40)
  move(60)
  expect(screen.getByRole('status').textContent).toBe('')
  move(40)
  expect(screen.getByText('好舒服呀…')).toBeTruthy()
  ready()
  fireEvent.doubleClick(button, { clientX: 60, clientY: 130 })
  expect(host.openChat).toHaveBeenCalledOnce()
})

it('distinguishes tickling from petting and immediately yields to recording', () => {
  const { move, refresh } = surface()
  for (const x of [40, 60, 40]) move(x, 130, 1)
  expect(screen.getByRole('status').textContent).toBe('')
  for (const x of [40, 60, 40]) move(x, 130)
  expect(screen.getByText('哈哈，好痒！')).toBeTruthy()
  refresh(true)
  expect(screen.getByText('聆听中…')).toBeTruthy()
  refresh()
  expect(screen.getByRole('status').textContent).toBe('')
})
