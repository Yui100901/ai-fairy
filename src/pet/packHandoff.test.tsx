// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getFrame } from '../appearance/frame'
import { testPng } from '../appearance/pngFixture'
import { defaults, type Visual } from '../profiles/model'
import { touchPoint, zoneAt } from './gesture'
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

it('replaces a live idle hotspot on the original and mirror without reloading for unrelated edits', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage: vi.fn(),
    getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 20, height: 20, close() {} }))
  const belly = { id: 'belly', action: 'core:idle', base: 'body', shape: 'rect', priority: 50,
    x: .3, y: .57, width: .4, height: .23, accepts: ['grip'] }
  let zones = [belly]
  let loads = 0
  invoke.mockImplementation(async (command: string) => {
    if (command === 'read_pack_still') return testPng()
    if (command !== 'resolve_pack_action') throw Error(command)
    const hotspots = zones
    loads++
    await new Promise(resolve => window.setTimeout(resolve, 50))
    return { resolvedAction: 'idle', regions: [], hotspots, posterAvailable: false,
      candidates: [{ assetId: 1, kind: 'still', frameCount: 1, hasAudio: false, hasPoster: false }] }
  })
  const visual = { ...defaults().pets[0]!, packId: 'demo', group: { mode: 'sync' as const, copies: [.75] } }
  function Group({ rev, stamp }: { rev: number; stamp?: string }) {
    const images = useGroupFrames({ ...visual, revision: rev, interactionMap: { hotspotRevision: stamp } },
      [164, 123].map(size => ({ size, pose: 'idle', action: 'idle' })))
    return <>{images}</>
  }
  const view = render(<Group rev={1} />)
  await advance(50)
  const canvases = Array.from(view.container.querySelectorAll('canvas'))
  expect(canvases).toHaveLength(2)
  for (const canvas of canvases)
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  function check(accepts?: string[], x = 50) {
    for (const canvas of canvases) {
      const hit = touchPoint(canvas, x, 70)
      expect(hit).not.toBeNull()
      expect(hit?.hotspot?.accepts).toEqual(accepts)
    }
  }
  check(['grip'])
  const both = { ...belly, accepts: ['touch', 'grip'] }
  zones = [both]
  view.rerender(<Group rev={2} stamp="both" />)
  for (const canvas of canvases) expect(getFrame(canvas)).toBeFalsy()
  await advance(50)
  check(['touch', 'grip'])
  view.rerender(<Group rev={3} stamp="both" />)
  check(['touch', 'grip'])
  expect(loads).toBe(2)
  zones = [{ ...both, x: .01 }]
  view.rerender(<Group rev={4} stamp="moved" />)
  await advance(50)
  check()
  check(['touch', 'grip'], 20)
  zones = [both]
  view.rerender(<Group rev={5} stamp="both" />)
  await advance(20)
  zones = []
  view.rerender(<Group rev={6} stamp="empty" />)
  await advance(30)
  for (const canvas of canvases) expect(getFrame(canvas)).toBeFalsy()
  await advance(20)
  check()
  zones = [belly]
  view.rerender(<Group rev={7} />)
  await advance(50)
  check(['grip'])
})
