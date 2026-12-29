// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Fairy } from './Fairy'
import { drawFairy } from './drawFairy'

vi.mock('./drawFairy', () => ({ drawFairy: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function setup(reduced: boolean) {
  vi.useFakeTimers()
  const preference = Object.assign(new EventTarget(), { matches: reduced })
  const context = {} as CanvasRenderingContext2D
  vi.stubGlobal('devicePixelRatio', 1.5)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('matchMedia', () => preference)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
  let intersect: (visible: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = visible => callback([{ isIntersecting: visible }])
    }
    observe() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  return {
    preference,
    show: (visible: boolean) => intersect(visible),
    hideWindow(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

test('pause while the window or canvas is hidden and dispose on unmount', () => {
  const { show, hideWindow } = setup(false)
  const view = render(<Fairy petId="codex" pose="idle" size={100} />)
  expect(drawFairy).toHaveBeenCalledWith(expect.anything(),
    { petId: 'codex', pose: 'idle', size: 150 }, 0)
  vi.advanceTimersByTime(1000)
  expect(drawFairy).toHaveBeenCalledTimes(13)
  show(false)
  vi.advanceTimersByTime(5000)
  hideWindow(true)
  show(true)
  vi.advanceTimersByTime(5000)
  expect(drawFairy).toHaveBeenCalledTimes(13)
  hideWindow(false)
  expect(drawFairy).toHaveBeenCalledTimes(14)
  expect(vi.mocked(drawFairy).mock.lastCall?.[2]).toBe(0)
  view.unmount()
  vi.advanceTimersByTime(5000)
  expect(drawFairy).toHaveBeenCalledTimes(14)
})

test('reduced motion keeps each new pose visible as a still frame', () => {
  const { preference } = setup(true)
  const view = render(<Fairy petId="antigravity" pose="idle" size={96} />)
  view.rerender(<Fairy petId="antigravity" pose="happy" size={96} />)
  vi.advanceTimersByTime(5000)
  expect(drawFairy).toHaveBeenCalledTimes(2)
  expect(drawFairy).toHaveBeenLastCalledWith(expect.anything(),
    { petId: 'antigravity', pose: 'happy', size: 144 }, 0)
  preference.matches = false
  preference.dispatchEvent(new Event('change'))
  vi.advanceTimersByTime(300)
  expect(vi.mocked(drawFairy).mock.calls.length).toBeGreaterThan(3)
})
