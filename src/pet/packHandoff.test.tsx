// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getFrame } from '../appearance/frame'
import { testPng } from '../appearance/pngFixture'
import { defaults, type Visual } from '../profiles/model'
import { zoneAt } from './gesture'
import { useGroupFrames } from './groupFrames'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

// Exercise the actual desktop owner, copy channel, pack adapter and renderer.
// Only the native asset lookup and the browser's PNG decoder are synthetic.
it('keeps 150% desktop pixels during delayed touch and idle loads but revokes both hit maps and acknowledgements', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 1.5)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const paint = vi.fn(), release = vi.fn(), touchPaint = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage: paint,
    getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 20, height: 20, close: release })))
  let latency = 0
  invoke.mockImplementation(async (command: string, payload: { action: string }) => {
    if (command === 'resolve_pack_action') {
      if (latency) await new Promise(resolve => window.setTimeout(resolve, latency))
      return {
        resolvedAction: payload.action, regions: [], posterAvailable: false,
        candidates: [{ assetId: 1, kind: 'still', frameCount: 1, hasAudio: false, hasPoster: false }],
      }
    }
    if (command === 'read_pack_still') return testPng()
    throw Error('unexpected command ' + command)
  })
  const visual: Visual = { ...defaults().pets[0]!, packId: 'demo', group: { mode: 'sync', copies: [.75] } }
  function Group({ touching = false, revision = visual.revision }: { touching?: boolean; revision?: number }) {
    const images = useGroupFrames({ ...visual, revision }, [164, 123].map(size => ({
      size, pose: touching ? 'happy' : 'idle', action: touching ? 'touched' : 'idle',
      localPose: touching ? 'touch:ear-left' : undefined, paint: touching ? touchPaint : undefined,
    })))
    return <>{images.map((image, i) => <button key={image.key} data-member={i}>{image}</button>)}</>
  }
  const view = render(<Group />)
  await advance(0)
  const canvases = Array.from(view.container.querySelectorAll('canvas'))
  expect(canvases.map(c => c.width)).toEqual([246, 185])
  const clears = canvases.map(canvas => {
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
    return vi.spyOn(canvas, 'width', 'set')
  })
  function check(active: boolean, erased = 0) {
    for (const [i, canvas] of canvases.entries()) {
      expect(clears[i]).toHaveBeenCalledTimes(erased)
      expect(!!getFrame(canvas)).toBe(active)
      expect(zoneAt(canvas, 50, 50)).toBe(active ? 'head' : null)
    }
  }
  check(true)
  expect(release).toHaveBeenCalledOnce()
  latency = 180
  view.rerender(<Group touching />)
  check(false)
  await advance(179)
  check(false)
  expect(paint).toHaveBeenCalledTimes(2)
  expect(touchPaint).not.toHaveBeenCalled()
  await advance(1)
  check(true)
  expect(touchPaint).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledTimes(4)
  view.rerender(<Group />)
  check(false)
  await advance(180)
  check(true)
  expect(paint).toHaveBeenCalledTimes(6)
  expect(release).toHaveBeenCalledTimes(3)
  latency = 300
  view.rerender(<Group touching />)
  await advance(100)
  check(false)
  view.rerender(<Group touching revision={visual.revision + 1} />)
  check(false, 1)
  await advance(200)
  check(false, 1)
  expect(touchPaint).toHaveBeenCalledOnce()
  await advance(100)
  check(true, 1)
  expect(touchPaint).toHaveBeenCalledTimes(2)
  latency = 800
  view.rerender(<Group revision={visual.revision + 1} />)
  await advance(400)
  check(false, 2)
  view.unmount()
  await advance(400)
  expect(paint).toHaveBeenCalledTimes(8)
  expect(touchPaint).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})
