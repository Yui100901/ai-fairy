// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Fairy } from './Fairy'
import { builtinAdapter } from './builtin'
import { getFrame } from './frame'
import { RenderSurface } from './RenderSurface'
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
  const disconnect = vi.fn()
  let intersect: (...entries: boolean[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = (...entries) => callback(entries.map(isIntersecting => ({ isIntersecting })))
    }
    observe() {}
    disconnect = disconnect
  })
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  return {
    preference, disconnect,
    show: (...entries: boolean[]) => intersect(...entries),
    hideWindow(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

test('pause while the window or canvas is hidden and dispose on unmount', () => {
  const { show, hideWindow } = setup(false)
  const view = render(<Fairy target="builtin" appearance="codex" pose="idle" size={100} />)
  expect(drawFairy).toHaveBeenCalledWith(expect.anything(),
    { appearance: 'codex', pose: 'idle', size: 150 }, 0)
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
  const view = render(<Fairy target="builtin" appearance="antigravity" pose="idle" size={96} />)
  view.rerender(<Fairy target="builtin" appearance="antigravity" pose="happy" size={96} />)
  vi.advanceTimersByTime(5000)
  expect(drawFairy).toHaveBeenCalledTimes(2)
  expect(drawFairy).toHaveBeenLastCalledWith(expect.anything(),
    { appearance: 'antigravity', pose: 'happy', size: 144 }, 0)
  preference.matches = false
  preference.dispatchEvent(new Event('change'))
  vi.advanceTimersByTime(300)
  expect(vi.mocked(drawFairy).mock.calls.length).toBeGreaterThan(3)
})

const registry = { builtin: builtinAdapter }

test('two owners can share a look and fall back offline without transferring frames on reorder', () => {
  setup(true)
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  const a = 'pet-' + '4'.repeat(32)
  const b = 'codex'
  const paint = vi.fn()
  const scene = (ids: string[], name: string, change = false) => <>
    {ids.map(id => <section key={id} aria-label={id === a ? name : '小白'}>
      <RenderSurface registry={registry} instanceId={id} target="floating" purpose="desktop"
        appearance={id === a && change ? 'dsh' : 'codex'} packId="unavailable"
        pose="happy" size={100} onPaint={paint} />
    </section>)}
  </>
  const view = render(scene([a, b], '四号'))
  const [first, second] = view.container.querySelectorAll('canvas')
  expect(paint.mock.calls).toEqual([[first], [second]])
  expect(getFrame(first!)?.rect).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  view.rerender(scene([b, a], '新名字'))
  expect(view.getByLabelText('新名字').querySelector('canvas')).toBe(first)
  expect(paint).toHaveBeenCalledTimes(2)
  view.rerender(scene([b, a], '新名字', true))
  expect(paint.mock.calls).toEqual([[first], [second], [first]])
  expect(drawFairy).toHaveBeenLastCalledWith(expect.anything(),
    { appearance: 'dsh', pose: 'happy', size: 150 }, 0)
  expect(network).not.toHaveBeenCalled()
  expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls.map(call => call[0]))
    .toEqual(['2d', '2d', '2d'])
  expect(vi.getTimerCount()).toBe(0)
})

test('repaints static frames at the current logical size and cross-screen pixel ratio', () => {
  const { preference } = setup(true)
  const firstScreen = new EventTarget()
  const secondScreen = new EventTarget()
  vi.stubGlobal('matchMedia', (query: string) => query.includes('reduced-motion') ? preference
    : query.includes('1.5dppx') ? firstScreen : secondScreen)
  const paint = vi.fn()
  const image = (size: number) => <Fairy target="builtin" appearance="dsh" pose="sleep" size={size} onPaint={paint} />
  const view = render(image(100))
  const canvas = view.container.querySelector('canvas')!
  expect(canvas.width).toBe(150)
  vi.stubGlobal('devicePixelRatio', 2)
  firstScreen.dispatchEvent(new Event('change'))
  expect(canvas.width).toBe(200)
  view.rerender(image(125))
  expect(canvas.width).toBe(250)
  expect(canvas.style.width).toBe('125px')
  vi.stubGlobal('devicePixelRatio', 1.25)
  window.dispatchEvent(new Event('resize'))
  expect(canvas.width).toBe(156)
  expect(paint).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
})

test('failed initialization or drawing stops only its own target with no retry timer', () => {
  setup(false)
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null)
  vi.mocked(drawFairy).mockImplementationOnce(() => { throw new Error('draw failed') })
  const paint = vi.fn()
  const view = render(<>
    <Fairy target="builtin" appearance="codex" pose="idle" size={80} onPaint={paint} />
    <Fairy target="builtin" appearance="dsh" pose="idle" size={80} onPaint={paint} />
    <Fairy target="builtin" appearance="antigravity" pose="idle" size={80} onPaint={paint} />
  </>)
  vi.advanceTimersByTime(1000)
  const [missing, broken, working] = view.container.querySelectorAll('canvas')
  expect(getFrame(missing!)).toBeNull()
  expect(getFrame(broken!)).toBeNull()
  expect(paint).toHaveBeenCalledTimes(13)
  expect(paint.mock.calls.every(([canvas]) => canvas === working)).toBe(true)
  expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(3)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

test('rapid remount releases visibility, screen and preference observers and invalidates the last frame', () => {
  const { preference, disconnect, show } = setup(false)
  const subscribe = vi.spyOn(preference, 'addEventListener')
  const unsubscribe = vi.spyOn(preference, 'removeEventListener')
  const added = vi.spyOn(window, 'addEventListener')
  const removed = vi.spyOn(window, 'removeEventListener')
  const watched = vi.spyOn(document, 'addEventListener')
  const unwatched = vi.spyOn(document, 'removeEventListener')
  for (let i = 0; i < 3; i++) {
    const view = render(<Fairy target="builtin" appearance="codex" pose="idle" size={75} />)
    const canvas = view.container.querySelector('canvas')!
    view.unmount()
    expect(getFrame(canvas)).toBeNull()
    show(false)
    show(true)
  }
  preference.dispatchEvent(new Event('change'))
  window.dispatchEvent(new Event('resize'))
  vi.advanceTimersByTime(5000)
  expect(disconnect).toHaveBeenCalledTimes(3)
  expect(unsubscribe.mock.calls).toEqual(subscribe.mock.calls)
  expect(removed.mock.calls.filter(([event]) => event === 'resize'))
    .toEqual(added.mock.calls.filter(([event]) => event === 'resize'))
  expect(unwatched.mock.calls.filter(([event]) => event === 'visibilitychange'))
    .toEqual(watched.mock.calls.filter(([event]) => event === 'visibilitychange'))
  expect(drawFairy).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

test('uses the last intersection when crossing both visibility edges in one delivery', () => {
  const { show } = setup(false)
  render(<Fairy target="moving" appearance="codex" pose="idle" size={80} />)
  show(false, true)
  vi.advanceTimersByTime(1000)
  expect(drawFairy).toHaveBeenCalledTimes(13)
  show(true, false)
  vi.advanceTimersByTime(1000)
  expect(drawFairy).toHaveBeenCalledTimes(13)
})
