// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { useInteractionReceipt } from './interactionReceipt'

it('ignores temporary posters and resets the last visible result on a new appearance', () => {
  const root = { current: document.createElement('main') }
  const canvas = document.createElement('canvas')
  root.current.append(canvas)
  const view = renderHook(key => useInteractionReceipt(root, key), { initialProps: 'one' })
  const frame = { interaction: { request: 'interaction:edge-peek-left', selected: 'core:idle',
    media: '静态图', reason: '缺少方向图' } } as RenderFrame
  act(() => setFrame(canvas, { ...frame, placeholder: true }))
  expect(view.result.current).toBe('')
  act(() => setFrame(canvas, frame))
  expect(view.result.current).toBe('侧身露头 · 左 → 待机 · 静态图 · 缺少方向图')
  view.rerender('two')
  expect(view.result.current).toBe('')
  view.unmount()
})
