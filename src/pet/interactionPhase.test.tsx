// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { peekOffset, useEdgeStage, usePeekOffset } from './interactionPhase'

afterEach(() => { cleanup(); vi.useRealTimers() })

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
  }
  const root = { current: document.createElement('main') }
  const canvas = document.createElement('canvas')
  root.current.append(canvas)
  const view = renderHook(() => usePeekOffset(root, 'left', 160, layout))
  const offset = () => root.current.style.getPropertyValue('--peek-offset')
  expect(offset()).toBe('-30px')
  setFrame(canvas, frame)
  expect(offset()).toBe('-54px')
  expect(peekOffset('right', 160, layout, frame)).toBe(74)
  expect(peekOffset('right', 160, layout, { ...frame, placeholder: true })).toBe(30)
  setFrame(canvas, { ...frame, regions: [] })
  expect(offset()).toBe('-30px')
  view.unmount()
  setFrame(canvas, frame)
  expect(offset()).toBe('')
})
