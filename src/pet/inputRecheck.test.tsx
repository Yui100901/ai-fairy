// @vitest-environment jsdom
import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { setFrame } from '../appearance/frame'
import { useHitMap } from './hitMap'

const tick = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function fixture(compatible = false, refresh = vi.fn(async () => {})) {
  const write = vi.fn(async (_rows: number[][]) => {})
  const host = { setMask: write, recheckMask: refresh } as unknown as Desktop
  const failed = vi.fn()
  function Pet() {
    const root = useRef<HTMLElement>(null)
    useHitMap(host, root, 'one', compatible, failed)
    return <main ref={root}><button><canvas /></button></main>
  }
  const view = render(<Pet />)
  const root = view.container.querySelector('main')!
  const canvas = root.querySelector('canvas')!
  Object.defineProperties(root, { clientWidth: { value: 160 }, clientHeight: { value: 160 } })
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 120, 90))
  const mask = vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]),
    width: 3, height: 1 }))
  const draw = () => setFrame(canvas, { aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 },
    alphaAt: () => 255, mask, copyTo() {} })
  function point(x: number, y: number, event = 'pointermove', extra: PointerEventInit = {}) {
    const input = new PointerEvent(event, {
      clientX: x, clientY: y, isPrimary: true, pointerType: 'mouse', bubbles: true, cancelable: true, ...extra,
    })
    canvas.dispatchEvent(input)
    return input
  }
  draw()
  await tick()
  return { point, refresh, write, failed, mask, draw, root, unmount: view.unmount }
}

it('requests one coordinate-free check on fast entry from solid or outside, preserving ordinary hover', async () => {
  const { point, refresh, write, mask, root, unmount } = await fixture()
  expect(write.mock.calls[0]![0][64]).toEqual([20, 60, 100, 140])
  const hover = vi.fn()
  root.addEventListener('pointermove', hover)
  point(42, 64)
  expect(refresh).not.toHaveBeenCalled()
  expect(point(42, 12).defaultPrevented).toBe(false)
  expect(refresh).toHaveBeenCalledExactlyOnceWith()
  for (let x = 43; x <= 118; x++) point(x, 12)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(hover).toHaveBeenCalledTimes(78)
  await tick()
  point(118, 12, 'pointerout')
  point(118, 12, 'pointerover')
  point(118, 12)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(mask).toHaveBeenCalledOnce()
  expect(write).toHaveBeenCalledOnce()
  unmount()
  await tick()
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: 42, clientY: 12, pointerType: 'mouse', isPrimary: true }))
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('keeps button sequences, capture, non-mouse input, repeated frames and compatibility mode out of the fast path', async () => {
  const { point, refresh, draw, unmount } = await fixture()
  point(42, 12, 'pointerdown', { buttons: 1 })
  point(42, 12, 'pointermove', { buttons: 1 })
  point(42, 12, 'pointermove', { buttons: 2 })
  point(42, 12, 'pointerup')
  point(42, 12, 'pointermove', { pointerType: 'pen' })
  point(42, 12, 'pointermove', { pointerType: 'touch' })
  point(42, 12, 'pointermove', { isPrimary: false })
  point(42, 12, 'pointerover', { relatedTarget: document.body })
  point(160, 12)
  point(42, 160)
  point(59.99, 64)
  point(100, 64)
  draw()
  await tick(5000)
  expect(refresh).not.toHaveBeenCalled()
  point(60, 64)
  expect(refresh).toHaveBeenCalledOnce()
  unmount()
  const alt = await fixture(true)
  alt.point(42, 12)
  expect(alt.refresh).not.toHaveBeenCalled()
})

it('coalesces while busy, tolerates failure and leaves periodic recovery and subsequent entries available', async () => {
  let release!: () => void
  const refresh = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockImplementationOnce(() => { throw Error('closed') })
  const { point, failed } = await fixture(false, refresh)
  const cross = () => { point(42, 64); point(42, 12) }
  cross()
  await tick(70)
  cross()
  expect(refresh).toHaveBeenCalledTimes(1)
  release()
  await tick()
  cross()
  expect(refresh).toHaveBeenCalledTimes(2)
  await tick(1)
  cross()
  expect(refresh).toHaveBeenCalledTimes(2)
  await tick()
  cross()
  expect(refresh).toHaveBeenCalledTimes(3)
  await tick()
  cross()
  expect(refresh).toHaveBeenCalledTimes(4)
  expect(failed).not.toHaveBeenCalled()
})
