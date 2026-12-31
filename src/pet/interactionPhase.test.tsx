// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { readMask } from './hitMap'
import { zoneAt } from './gesture'
import { peekGeometry } from './peekGeometry'
import { peekOffset, useEdgeStage, usePeekOffset } from './interactionPhase'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it('interrupts hide on approach, holds until a real change and never queues the previous side', () => {
  vi.useFakeTimers()
  type State = { side?: 'left' | 'right'; collapsed: boolean }
  const view = renderHook(({ side, collapsed }: State) => useEdgeStage(side, collapsed),
    { initialProps: { side: 'left', collapsed: true } as State })
  const round = view.result.current!.round
  expect(view.result.current!.action).toBe('interaction:edge-hide-left')
  act(() => vi.advanceTimersByTime(100))
  view.rerender({ side: 'left', collapsed: false })
  act(() => vi.advanceTimersByTime(200))
  expect(view.result.current).toEqual({ round, action: 'interaction:edge-show-left' })
  view.rerender({ side: 'left', collapsed: true })
  act(() => vi.advanceTimersByTime(20_000))
  expect(view.result.current).toEqual({ round, action: 'interaction:edge-peek-left' })
  view.rerender({ side: 'right', collapsed: true })
  expect(view.result.current!.round).not.toBe(round)
  expect(view.result.current!.action).toBe('interaction:edge-hide-right')
  act(() => vi.advanceTimersByTime(220))
  expect(view.result.current!.action).toBe('interaction:edge-peek-right')
  view.rerender({ side: 'right', collapsed: false })
  view.rerender({ collapsed: false })
  act(() => vi.advanceTimersByTime(1000))
  expect(view.result.current).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps both head bounds inside the window and forgets stale geometry when the frame changes', () => {
  const layout = { size: 100, left: 30 }
  const frame: RenderFrame = {
    rect: { x: .25, y: 0, width: .5, height: 1 }, aspect: .5,
    regions: [{ id: 'head', x: .1, y: 0, width: .4, height: .4 }],
    alphaAt: () => 255, copyTo: () => {},
    mask: () => ({ width: 20, height: 20, data: new Uint8ClampedArray(1600).fill(255) }),
  }
  const root = { current: document.createElement('main') }
  const canvas = document.createElement('canvas')
  root.current.append(canvas)
  const view = renderHook(() => usePeekOffset(root, 'left', 160, layout))
  const offset = () => root.current.style.getPropertyValue('--peek-offset')
  expect(offset()).toBe('-30px')
  setFrame(canvas, frame)
  expect(offset()).toBe('-55px')
  expect(peekOffset('right', 160, layout, frame)).toBe(75)
  expect(peekOffset('right', 160, layout, { ...frame, placeholder: true })).toBe(30)
  setFrame(canvas, { ...frame, regions: [] })
  expect(offset()).toBe('-30px')
  view.unmount()
  setFrame(canvas, frame)
  expect(offset()).toBe('')
})

// Draw two asymmetric portraits in memory. The neck and legs extend far
// below the face, and there is empty space on both sides of the artwork.
function portrait(dpr: number, right: boolean): RenderFrame {
  const size = 100 * dpr
  const data = new Uint8ClampedArray(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (right ? size - i - .5 : i + .5) / size
      const y = (j + .5) / size
      if (x >= .56 && x < .9 && y >= .1 && y < .5 ||
        x >= .2 && x < .8 && y >= .5 && y < .96) data[(j * size + i) * 4 + 3] = 255
    }
  }
  return {
    aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 },
    regions: [{ id: 'head', x: right ? .1 : .56, y: .1, width: .34, height: .4 }],
    mask: () => ({ width: size, height: size, data }),
    alphaAt: (u, v) => data[(Math.floor(v * size) * size + Math.floor(u * size)) * 4 + 3]!,
    copyTo: () => {},
  }
}

it.each(['left', 'right'] as const)('projects the %s face and hand across scales and keeps only the exposed mask', side => {
  const right = side === 'right'
  for (const scale of [.5, 1, 2]) for (const dpi of [1, 1.5]) {
    const size = Math.round(164 * scale)
    const width = Math.max(160, Math.round(176 * scale))
    const left = Math.floor((width - size) / 2)
    const root = { current: document.createElement('main') }
    Object.defineProperties(root.current, { clientWidth: { value: width }, clientHeight: { value: size } })
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = Math.round(size * dpi)
    root.current.append(canvas)
    const frame = portrait(dpi, right)
    const view = renderHook(() => usePeekOffset(root, side, width, { size, left }))
    setFrame(canvas, frame)
    const offset = () => parseFloat(root.current.style.getPropertyValue('--peek-offset')) || 0
    const origin = () => left + offset()
    vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => new DOMRect(origin(), 0, size, size))
    const face = frame.regions[0]!
    expect(origin() + face.x * size).toBeGreaterThanOrEqual(0)
    expect(origin() + (face.x + face.width) * size).toBeLessThanOrEqual(width)
    expect(Math.abs(offset())).toBeGreaterThan(left + .44 * size)
    const x = () => origin() + (right ? .3 : .7) * size
    expect(zoneAt(canvas, x(), size * .24)).toBe('head')
    expect(zoneAt(canvas, x(), size * .51)).toBe('body')
    expect(zoneAt(canvas, x(), size * .91)).toBeNull()
    const mask = readMask(root.current)
    expect(mask[Math.floor(.2 * size)]).toHaveLength(2)
    expect(mask[Math.floor(.91 * size)]).toEqual([])
    expect(mask[0]).toEqual([])
    const hand = { id: 'hand', atMs: 0, x: right ? .7 : .3, y: .6 }
    setFrame(canvas, { ...frame, interaction: { request: 'interaction:edge-peek', selected: 'interaction:edge-peek',
      media: '精灵图', markers: [hand] } })
    const gripX = origin() + (right ? .59 : .41) * size
    expect(gripX).toBeGreaterThan(0)
    expect(gripX).toBeLessThan(width)
    expect(zoneAt(canvas, gripX, .616 * size)).toBe('body')
    view.unmount()
    expect(canvas.style.clipPath).toBe('')
    expect(readMask(root.current)[Math.floor(.91 * size)]).toHaveLength(2)
  }
})

it('keeps the full silhouette for an old image, invalid or empty head, unreadable mask and stale poster', () => {
  const frame = portrait(1, false)
  const full = { inset: .2 }
  expect(peekGeometry('left', { ...frame, regions: [] })).toEqual(full)
  for (const x of [-1, 0, .97]) {
    expect(peekGeometry('left', { ...frame, regions: [{ id: 'head', x, y: 0, width: .1, height: .1 }] })).toEqual(full)
  }
  expect(peekGeometry('right', { ...frame, mask: () => { throw Error() } })).toEqual({ inset: 0 })
  expect(peekGeometry('left', { ...frame, placeholder: true })).toEqual({ inset: 0 })
})
