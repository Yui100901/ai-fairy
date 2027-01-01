// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { RenderSurface } from '../appearance/RenderSurface'
import type { Registry, RenderContext } from '../appearance/renderer'
import type { RenderFrame } from '../appearance/frame'
import type { Desktop } from '../desktop'
import { usePeekOffset } from './interactionPhase'
import { usePerchAlignment } from './Perch'
import { silhouette, useHitMap } from './hitMap'
import { usePetViewport } from './viewport'
import { zoneAt } from './gesture'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function sprite(left: number, bottom = 90, width = 20): RenderFrame {
  const data = new Uint8ClampedArray(100 * 100 * 4)
  for (let y = 10; y < bottom; y++) {
    for (let x = left; x < left + width; x++) data[4 * (100 * y + x) + 3] = 255
  }
  return {
    mask: () => ({ width: 100, height: 100, data }),
    alphaAt: (x, y) => data[4 * (100 * Math.floor(100 * y) + Math.floor(100 * x)) + 3]!,
    rect: { x: 0, y: 0, width: 1, height: 1 }, regions: [], aspect: 1, copyTo() {},
  }
}

// Only the decoder is replaced. Exercise the real renderer lifecycle,
// including its 250 ms status throttle and the desktop mask scheduler.
function stage(walk = false, maxScale?: 2, watchScale?: Desktop['watchScale']) {
  vi.useFakeTimers()
  let player!: RenderContext
  const registry: Registry = { pack: {
    capabilities: { hit: true, motion: true },
    start(ctx) { player = ctx; return { dispose() {} } },
  } }
  const setMask = vi.fn(async (_rows: number[][]) => {})
  const host = { setMask } as unknown as Desktop
  const failed = vi.fn()
  const action = walk ? 'interaction:ledge-walk-left' : 'interaction:edge-peek-left'
  function View({ packId }: { packId: string }) {
    usePetViewport(watchScale)
    const root = useRef<HTMLElement>(null)
    usePeekOffset(root, walk ? undefined : 'left', 100, { size: 100, left: 0 })
    usePerchAlignment(root, walk ? .9 : undefined, 100, false, walk ? 'left' : undefined, true)
    useHitMap(host, root, packId, false, failed, maxScale)
    return <main ref={root}><button data-member="0"><RenderSurface registry={registry} target="test"
      packId={packId} size={100} appearance="codex" pose="idle" action={action} purpose="desktop" /></button></main>
  }
  const view = render(<View packId="a" />)
  const root = view.container.querySelector('main')!
  const canvas = root.querySelector('canvas')!
  Object.defineProperties(root, { clientWidth: { value: 100 }, clientHeight: { value: 100 } })
  const offset = () => Number.parseFloat(root.style.getPropertyValue('--peek-offset')) || 0
  const baseline = () => Number.parseFloat(root.style.getPropertyValue('--support-offset').slice(2)) || 0
  vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => new DOMRect(offset(), baseline(), 100, 100))
  const status = vi.fn()
  root.addEventListener('fairy-frame-ready', status)
  return {
    canvas, offset, baseline, setMask, status, current: () => player,
    row: (y: number) => setMask.mock.calls.at(-1)![0][y],
    draw: (f: RenderFrame) => act(() => player.publish(() => f)),
    clear: () => act(() => player.invalidate()),
    replace: () => {
      const old = player
      view.rerender(<View packId="b" />)
      act(() => old.publish(() => sprite(80)))
    },
  }
}

async function tick(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it('holds the second 10 fps frame at the edge and sends only changed desktop pixels', async () => {
  const app = stage()
  app.draw(sprite(70))
  await tick(100)
  expect(app.offset()).toBe(-70)
  expect(app.row(35)).toEqual([0, 20])
  app.draw(sprite(10))
  expect(app.offset()).toBe(-10)
  await tick(1000)
  expect(app.offset()).toBe(-10)
  expect(app.status).toHaveBeenCalledOnce()
  expect(app.setMask).toHaveBeenCalledOnce()
  expect(zoneAt(app.canvas, 10, 35)).toBe('head')
  expect(zoneAt(app.canvas, 24, 35)).toBeNull()
  app.draw(sprite(10, 90, 10))
  await tick(20)
  expect(app.row(35)).toEqual([0, 10])
  expect(app.status).toHaveBeenCalledTimes(2)
  app.draw({ ...sprite(10), regions: [{ id: 'head', x: .1, y: .1, width: .2, height: .2 }] })
  await tick(20)
  expect(app.row(18)).toEqual([0, 20])
  expect(zoneAt(app.canvas, .5, 18)).toBe('head')
  expect(zoneAt(app.canvas, 20.5, 18)).toBeNull()
  expect(app.row(80)).toEqual([])
  expect(zoneAt(app.canvas, 10, 80)).toBeNull()
  app.replace()
  expect(app.canvas.style.clipPath).toBe('')
  expect(app.offset()).toBe(0)
  await tick(20)
  expect(app.row(18)).toEqual([])
  app.draw(sprite(50))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  // A restored window must still pass through until its next usable frame.
  expect(app.setMask).toHaveBeenLastCalledWith(Array.from({ length: 100 }, () => []))
  expect(app.offset()).toBe(0)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expect(app.row(35)).toEqual([])
  app.draw(sprite(30))
  await tick(20)
  expect(app.offset()).toBe(-30)
  expect(app.row(35)).toEqual([0, 20])
})

it('aligns the walking foot every 83 ms, even between ordinary status signals', async () => {
  const app = stage(true)
  const action = 'interaction:ledge-walk-left'
  for (const [step, bottom] of [90, 80, 87, 90].entries()) {
    app.draw({ ...sprite(5 + step, bottom), interaction: { request: action, selected: action,
      media: '精灵图', markers: [{ id: 'foot', atMs: 0, y: 1 }] } })
    expect(app.baseline()).toBe(90 - bottom)
    await tick(83)
    expect(app.row(89)).toEqual([5 + step, 25 + step])
    expect(app.row(90)).toEqual([])
  }
  expect(app.status).toHaveBeenCalledOnce()
  app.clear()
  await tick(20)
  expect(app.row(89)).toEqual([])
})

it.each(['movie', 'still'])('retires old hits during a poster and re-enables only the final %s', async source => {
  const app = stage(true)
  app.draw(sprite(70))
  await tick(20)
  expect(app.row(35)).toEqual([70, 90])
  const card = sprite(10)
  const mask = vi.fn(card.mask)
  const alpha = vi.fn(card.alphaAt)
  app.draw({ ...card, placeholder: true, mask, alphaAt: alpha })
  // Even before the next host sample, both the retired silhouette and
  // the poster's own opaque pixels must be inert.
  expect(zoneAt(app.canvas, 75, 35)).toBeNull()
  expect(zoneAt(app.canvas, 15, 35)).toBeNull()
  await tick(20)
  expect(app.setMask.mock.calls.at(-1)![0]).toHaveLength(100)
  expect(app.row(35)).toEqual([])
  expect(mask).not.toHaveBeenCalled()
  expect(alpha).not.toHaveBeenCalled()
  app.draw(source === 'movie' ? sprite(40) : { ...card, placeholder: false, fallback: '静态图' })
  await tick(20)
  expect(app.row(35)).toEqual(source === 'movie' ? [40, 60] : [10, 30])
  expect(zoneAt(app.canvas, 15, 35)).toBe(source === 'movie' ? null : 'head')
  expect(zoneAt(app.canvas, 45, 35)).toBe(source === 'movie' ? 'head' : null)
})

it('announces a first real video frame immediately after its temporary poster', async () => {
  const app = stage()
  app.draw({ ...sprite(10), placeholder: true })
  await tick(15)
  app.draw(sprite(20))
  app.draw(sprite(30))
  expect(app.status).toHaveBeenCalledTimes(2)
  expect(app.offset()).toBe(-30)
})

it('keeps logical rows if the desktop does not advertise doubled input', async () => {
  vi.stubGlobal('devicePixelRatio', 2)
  try {
    const app = stage()
    app.draw(sprite(30))
    await tick(100)
    expect(app.setMask.mock.calls.at(-1)).toHaveLength(1)
    expect(app.setMask.mock.calls.at(-1)![0]).toHaveLength(100)
    expect(app.row(35)).toEqual([0, 20])
  } finally { vi.unstubAllGlobals() }
})

it('publishes the device scale with its rows and retires a hidden X11 surface transparently', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('devicePixelRatio', 2)
  try {
    const app = stage(false, 2)
    app.draw(sprite(30))
    await tick(100)
    expect(app.setMask).toHaveBeenLastCalledWith(expect.any(Array), 2)
    expect(app.setMask.mock.calls.at(-1)![0]).toHaveLength(200)
    expect(app.row(70)).toEqual([0, 40])
    expect(silhouette(app.canvas.closest('main')!)?.[35]).toEqual([0, 20])
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    await tick(100)
    expect(app.setMask).toHaveBeenLastCalledWith(Array.from({ length: 100 }, () => []))
    vi.stubGlobal('devicePixelRatio', 1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    app.draw(sprite(30))
    await tick(100)
    expect(app.setMask.mock.calls.at(-1)).toHaveLength(1)
    expect(app.setMask.mock.calls.at(-1)![0]).toHaveLength(100)
    expect(app.row(35)).toEqual([0, 20])
  } finally { vi.unstubAllGlobals() }
})

it('keeps a refreshed writer transparent and releases compatibility and retired windows', async () => {
  vi.useFakeTimers()
  const write = vi.fn(async (_rows: number[][]) => {})
  const host = { setMask: write } as unknown as Desktop
  function Surface({ api, compatible = false }: { api: Desktop; compatible?: boolean }) {
    const root = useRef<HTMLElement>(null)
    useHitMap(api, root, 'same window', compatible, vi.fn())
    return <main ref={root} />
  }
  const view = render(<Surface api={host} />)
  Object.defineProperty(view.container.querySelector('main')!, 'clientHeight', { value: 3 })
  const refreshed = { ...host }
  view.rerender(<Surface api={refreshed} />)
  await tick(20)
  expect(write).toHaveBeenCalledWith([[], [], []])
  expect(write).not.toHaveBeenCalledWith([])

  view.rerender(<Surface api={refreshed} compatible />)
  await tick(20)
  expect(write).toHaveBeenLastCalledWith([])
  view.rerender(<Surface api={refreshed} />)
  await tick(20)
  expect(write).toHaveBeenLastCalledWith([[], [], []])
  view.unmount()
  await tick(20)
  expect(write).toHaveBeenLastCalledWith([])
})

it('rebuilds the still frame and mask before a gesture when only the native scale changes', async () => {
  vi.stubGlobal('devicePixelRatio', 2)
  try {
    let changed!: () => void
    const app = stage(true, 2, async handler => {
      changed = handler
      return () => {}
    })
    app.draw(sprite(70))
    await tick(40)
    expect(app.current().dpr).toBe(2)
    expect(app.row(70)).toEqual([140, 180])
    for (const ratio of [1, 2]) {
      const prior = app.current()
      vi.stubGlobal('devicePixelRatio', ratio)
      changed()
      await tick(32)
      expect(prior.signal.aborted).toBe(true)
      expect(app.current().dpr).toBe(ratio)
      expect(zoneAt(app.canvas, 75, 35)).toBeNull()
      app.draw(sprite(70))
      await tick(32)
      expect(app.row(35 * ratio)).toEqual([70 * ratio, 90 * ratio])
      expect(zoneAt(app.canvas, 75, 35)).toBe('head')
    }
  } finally { vi.unstubAllGlobals() }
})
