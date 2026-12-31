// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { zoneAt } from '../pet/gesture'
import { publishMask, readMask } from '../pet/hitMap'
import { useGroupFrames } from '../pet/groupFrames'
import { defaults } from '../profiles/model'
import type { Desktop } from '../desktop'
import { Fairy } from './Fairy'
import { getFrame } from './frame'
import { autoView } from './model3d'
import { modelFrame } from './modelFrame'

const invoke = vi.hoisted(() => vi.fn())
const openScene = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('./three', () => ({ openScene }))
const regions = [
  { id: 'body', x: 0, y: 0, width: 1, height: 1 },
  { id: 'head', x: 0, y: 0, width: 1, height: .25 },
] as const
const model = { type: 'glb', assetId: 0, view: autoView, clips: {}, expressions: [], animations: [] }
const flat = { kind: 'still', assetId: 2, hasAudio: true }
const run = async () => act(async () => { await vi.dynamicImportSettled() })
const drawImage = vi.fn()
const pixels = vi.fn()
const draws = vi.fn()
const dispose = vi.fn()

function silhouette(width: number, height: number, x: number, y: number, w: number, h: number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) data[(j * width + i) * 4 + 3] = 24
  }
  return { data, width, height }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 6, height: 3, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage, getImageData: pixels,
  } as unknown as CanvasRenderingContext2D)
  pixels.mockImplementation((_x, _y, w, h) => silhouette(w, h, 0, 0, w, h))
  invoke.mockImplementation(async (cmd, { action }) => {
    if (cmd === 'resolve_pack_action') return {
      model, regions: action === 'happy' ? [regions[0]] : regions, preferred: '3d',
      candidates: [{ ...flat, assetId: action === 'happy' ? 3 : 2 }],
    }
    if (cmd === 'read_pack_model') return new ArrayBuffer(8)
    if (cmd === 'read_pack_still') return testPng('approved')
    throw Error('unexpected IPC')
  })
  openScene.mockImplementation(async () => ({
    draw: draws.mockReturnValue(document.createElement('canvas')),
    animated: false, update() {}, dispose,
    stats: () => ({ contexts: 1, scenes: 1 }),
  }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

it('computes the visible bounds lazily and shares one read across alpha, region and mask queries', () => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 8
  const output = canvas.getContext('2d')!
  const data = silhouette(8, 8, 2, 3, 4, 4)
  data.data[(4 * 8 + 3) * 4 + 3] = 23 // internal hole
  data.data[3] = 23 // outer fringe
  pixels.mockReturnValueOnce(data)
  const { frame, retire } = modelFrame(canvas, output, [])
  expect(pixels).not.toHaveBeenCalled()
  expect(frame.rect).toEqual({ x: .25, y: .375, width: .5, height: .5 })
  expect(frame.mask!()).toBe(data)
  expect(frame.alphaAt(.4, .5)).toBe(23)
  expect(frame.alphaAt(.3, .5)).toBe(24)
  expect(frame.alphaAt(1, .5)).toBe(0)
  expect(pixels).toHaveBeenCalledOnce()
  retire()
  frame.copyTo(document.createElement('canvas'))
  expect(drawImage).not.toHaveBeenCalled()
  expect(frame.alphaAt(.3, .5)).toBe(0)
  expect(frame.mask!().data.length).toBe(0)
  expect(frame.rect.width).toBe(0)
  expect(pixels).toHaveBeenCalledOnce()
})

it('refreshes a static model immediately across camera and DPI changes and retires it on fallback', async () => {
  const input = { target: 'main', appearance: 'codex', packId: 'one', size: 8, pose: 'idle' } as const
  const view = render(<Fairy {...input} />)
  await run()
  const canvas = view.container.querySelector('canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 80, 80))
  const initial = getFrame(canvas)!
  pixels.mockReturnValueOnce(silhouette(8, 8, 2, 3, 4, 4))
  expect(zoneAt(canvas, 40, 45)).toBeNull()
  expect(zoneAt(canvas, 40, 55)).toBe('head')
  expect(zoneAt(canvas, 40, 70)).toBe('body')
  expect(pixels).toHaveBeenCalledOnce()
  const refresh = vi.fn()
  canvas.addEventListener('fairy-frame-ready', refresh)
  vi.stubGlobal('devicePixelRatio', 2)
  fireEvent(window, new Event('resize'))
  expect(canvas.width).toBe(16)
  expect(refresh).toHaveBeenCalledOnce()
  expect(initial.alphaAt(.5, .5)).toBe(0)
  pixels.mockReturnValueOnce(silhouette(16, 16, 6, 0, 8, 8))
  view.rerender(<Fairy {...input} action="happy" modelSettings={{ packId: 'one',
    view: { yaw: 90, x: .25, y: -.5, zoom: 1.5 } }} />)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(zoneAt(canvas, 40, 70)).toBeNull()
  expect(zoneAt(canvas, 60, 25)).toBe('head')
  const current = getFrame(canvas)!
  const lost = openScene.mock.calls[0]![2]
  lost('上下文丢失')
  expect(getFrame(canvas)).toBeNull()
  expect(current.mask!().data).toHaveLength(0)
  await run()
  expect(openScene).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'one', assetId: 3 })
  expect(canvas.width).toBe(16)
  expect(getFrame(canvas)?.aspect).toBe(2)
  expect(zoneAt(canvas, 60, 25)).toBeNull()
  expect(zoneAt(canvas, 60, 45)).toBe('body')
  expect(refresh).toHaveBeenCalledTimes(4)
  lost('旧通知')
  await run()
  expect(getFrame(canvas)?.aspect).toBe(2)
  view.unmount()
  expect(dispose).toHaveBeenCalledOnce()
})

function Group({ sizes, turns }: { sizes: number[]; turns: number[] }) {
  const visual = { ...defaults().pets[0]!, packId: 'one',
    group: { mode: 'free' as const, copies: sizes.slice(1) } }
  const images = useGroupFrames(visual, sizes.map((size, i) => ({
    size, action: turns[i] ? 'playing' : 'idle', pose: turns[i] ? 'happy' : 'idle', timeline: turns[i],
  })))
  return <div className="fairy-stage">{images.map((image, i) =>
    <button key={image.key} data-member={i}>{image}</button>)}</div>
}

it('splits only incompatible timelines and keeps the surviving scene across source moves and merges', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = render(<Group sizes={[8, 6, 4]} turns={[0, 0, 0]} />)
  await run()
  const root = view.container
  const member = (index: number) => root.querySelector<HTMLCanvasElement>(`[data-member="${index}"] canvas`)!
  const source = member(0)
  expect(openScene).toHaveBeenCalledOnce()
  expect(draws).toHaveBeenCalledOnce()
  expect(drawImage).toHaveBeenCalledTimes(3)
  Object.defineProperties(root, { clientWidth: { value: 12 }, clientHeight: { value: 4 } })
  for (const i of [0, 1, 2]) {
    vi.spyOn(member(i), 'getBoundingClientRect').mockReturnValue(new DOMRect(i * 4, 0, 4, 4))
    expect(getFrame(member(i))).toBe(getFrame(source))
  }
  readMask(root)
  readMask(root)
  expect(zoneAt(member(2), 9, 1)).toBe('body')
  expect(pixels).toHaveBeenCalledOnce()
  drawImage.mockClear()
  view.rerender(<Group sizes={[4, 6, 9]} turns={[0, 0, 0]} />)
  expect(member(2)).toBe(source)
  expect(drawImage).toHaveBeenCalledTimes(3)
  expect(openScene).toHaveBeenCalledOnce()
  view.rerender(<Group sizes={[4, 6, 9]} turns={[1, 1, 0]} />)
  await run()
  const split = member(1)
  expect(openScene).toHaveBeenCalledTimes(2)
  view.rerender(<Group sizes={[4, 6, 9]} turns={[1, 1, 2]} />)
  expect(getFrame(member(0))).not.toBe(getFrame(member(2)))
  view.rerender(<Group sizes={[4, 6, 9]} turns={[1, 1, 1]} />)
  expect(dispose).toHaveBeenCalledOnce()
  expect(member(2)).toBe(split)
  view.rerender(<Group sizes={[4, 6, 9]} turns={[0, 0, 0]} />)
  await run()
  expect(member(2)).toBe(split)
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(invoke.mock.calls.filter(([name]) => name === 'read_pack_model')).toHaveLength(1)
  expect(invoke.mock.calls.every(([name]) => name === 'resolve_pack_action' || name === 'read_pack_model')).toBe(true)
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  const count = draws.mock.calls.length
  await act(async () => vi.advanceTimersByTimeAsync(15000))
  expect(draws).toHaveBeenCalledTimes(count)
  for (const i of [0, 1, 2]) expect(getFrame(member(i))).toBeNull()
  expect(dispose).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await run()
  expect(openScene).toHaveBeenCalledTimes(3)
  view.unmount()
  expect(dispose).toHaveBeenCalledTimes(3)
})

it('never lets a slow native mask overwrite a newer generation or stale error recovery', async () => {
  let finish!: () => void
  const setMask = vi.fn(async (_rows: number[][]) => {})
    .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const host = { setMask } as unknown as Desktop
  const failed = vi.fn()
  const first = publishMask(host, [[1, 2]], failed)
  void publishMask(host, [[3, 4]], failed)
  void publishMask(host, [[]], failed)
  expect(setMask).toHaveBeenCalledOnce()
  finish()
  await first
  expect(setMask.mock.calls).toEqual([[[[1, 2]]], [[[]]]])
  expect(failed).not.toHaveBeenCalled()
})
