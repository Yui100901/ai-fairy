// @vitest-environment jsdom
import { useLayoutEffect, useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getFrame, setFrame, type RenderFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { zoneAt } from './gesture'
import { useGroupFrames } from './groupFrames'
import { readMask } from './hitMap'

const players = new Map<HTMLCanvasElement, (frame: RenderFrame | null) => void>()
vi.mock('../appearance/Fairy', () => ({
  Fairy({ onPaint, onInvalidate }: { onPaint(canvas: HTMLCanvasElement): void; onInvalidate(): void }) {
    const ref = useRef<HTMLCanvasElement>(null)
    useLayoutEffect(() => {
      const canvas = ref.current!
      setFrame(canvas, null)
      players.set(canvas, frame => {
        setFrame(canvas, frame)
        if (frame) onPaint(canvas)
        else onInvalidate()
      })
      return () => { players.delete(canvas); onInvalidate() }
    }, [onPaint, onInvalidate])
    return <canvas ref={ref} />
  },
}))

function Group({ sizes, expressions }: { sizes: number[]; expressions?: string[] }) {
  const root = useRef<HTMLDivElement>(null)
  const images = useGroupFrames(defaults().pets[0]!, sizes.map((size, i) => ({
    size, action: 'idle', pose: 'idle', expression: expressions?.[i],
  })), root)
  return <div ref={root}>{images.map((image, i) => <button key={image.key} data-member={i}>{image}</button>)}</div>
}
const canvas = (index: number) => document.querySelector<HTMLCanvasElement>(`[data-member="${index}"] canvas`)!
const frame = (): RenderFrame => ({
  aspect: 2,
  rect: { x: .125, y: .25, width: .75, height: .5 },
  regions: [{ id: 'body', x: 0, y: 0, width: 1, height: 1 },
    { id: 'head', x: 0, y: 0, width: .5, height: .5 }],
  alphaAt: (u: number) => u > .5 ? 23 : 24,
  copyTo: vi.fn(),
})
afterEach(() => {
  cleanup()
  expect(players.size).toBe(0)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('displays the shared poster on both canvases but enables hits only for the final still', () => {
  const { container } = render(<Group sizes={[100, 75]} />)
  const emit = players.get(canvas(0))!
  Object.defineProperties(container, { clientWidth: { value: 12 }, clientHeight: { value: 4 } })
  vi.spyOn(canvas(0), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 8, 4))
  vi.spyOn(canvas(1), 'getBoundingClientRect').mockReturnValue(new DOMRect(4, 0, 8, 4))
  const poster = { ...frame(), placeholder: true }
  emit(poster)
  expect(poster.copyTo).toHaveBeenCalledWith(canvas(1))
  expect(getFrame(canvas(1))).toBe(poster)
  expect(zoneAt(canvas(0), 2, 1.25)).toBeNull()
  expect(zoneAt(canvas(1), 6, 1.25)).toBeNull()
  expect(readMask(container)).toEqual([[], [], [], []])
  emit({ ...poster, placeholder: false, fallback: '静态图' })
  expect(zoneAt(canvas(0), 2, 1.25)).toBe('head')
  expect(zoneAt(canvas(1), 6, 1.25)).toBe('head')
  expect(readMask(container)[1]).toEqual([1, 4, 5, 8])
})

it('uses a non-2D frame for hits, copies, refresh and the visible union, never reading the canvas', () => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    throw new Error('no 2D context')
  })
  const view = render(<Group sizes={[100]} />)
  const source = canvas(0)
  const emit = players.get(source)!
  const still = frame()
  emit(still)
  view.rerender(<Group sizes={[100, 75]} />)
  expect(players.size).toBe(1)
  expect(still.copyTo).toHaveBeenCalledExactlyOnceWith(canvas(1))
  expect(getFrame(canvas(1))).toBe(still)

  const root = view.container
  Object.defineProperties(root, { clientWidth: { value: 12 }, clientHeight: { value: 4 } })
  vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 8, 4))
  vi.spyOn(canvas(1), 'getBoundingClientRect').mockReturnValue(new DOMRect(4, 0, 8, 4))
  expect(zoneAt(canvas(1), 4, 1.25)).toBeNull()
  expect(zoneAt(canvas(1), 6, .5)).toBeNull()
  expect(zoneAt(canvas(1), 6, 1.25)).toBe('head')
  expect(zoneAt(canvas(1), 6, 2.25)).toBe('body')
  expect(zoneAt(canvas(1), 9, 1.25)).toBeNull()
  expect(readMask(root)).toEqual([[], [1, 4, 5, 8], [1, 4, 5, 8], []])

  const refresh = vi.fn()
  root.addEventListener('fairy-frame-ready', refresh)
  const mask = vi.fn(() => ({ width: 2, height: 1, data: Uint8ClampedArray.of(0, 0, 0, 23, 0, 0, 0, 24) }))
  emit({ ...still, regions: [], alphaAt: u => u < .5 ? 23 : 24, mask })
  expect(refresh).toHaveBeenCalled()
  expect(readMask(root)).toEqual([[], [4, 7, 8, 11], [4, 7, 8, 11], []])
  expect(mask).toHaveBeenCalledOnce()
  expect(zoneAt(canvas(1), 6, 1.25)).toBeNull()
  expect(zoneAt(canvas(1), 9, 1.25)).toBe('head')
  emit(null)
  expect(getFrame(canvas(1))).toBeNull()
  expect(readMask(root)).toEqual([[], [], [], []])
  expect(context).not.toHaveBeenCalled()
})

it('moves a single player when the largest member hides or leaves and drops obsolete subscriptions', () => {
  let report!: (element: Element, visible: boolean) => void
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
      report = (target, isIntersecting) => act(() => cb([{ target, isIntersecting }]))
    }
    observe() {}
    disconnect = disconnect
  })
  const view = render(<Group sizes={[100, 120]} />)
  const source = canvas(1)
  const emit = players.get(source)!
  const still = frame()
  emit(still)
  const previous = report
  report(source.parentElement!, false)
  expect(canvas(0)).toBe(source)
  expect(getFrame(canvas(1))).toBeNull()
  previous(source.parentElement!, false)
  expect(canvas(0)).toBe(source)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  report(canvas(1).parentElement!, true)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(canvas(1)).toBe(source)
  emit(still)
  view.rerender(<Group sizes={[100]} />)
  expect(canvas(0)).toBe(source)
  vi.mocked(still.copyTo).mockClear()
  emit(still)
  expect(still.copyTo).not.toHaveBeenCalled()
  view.rerender(<Group sizes={[100, 100]} expressions={['smile', 'tired']} />)
  expect(players.size).toBe(2)
  view.unmount()
  expect(disconnect).toHaveBeenCalled()
})
