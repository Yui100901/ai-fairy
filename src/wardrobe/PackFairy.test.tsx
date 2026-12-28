// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PackFairy } from './PackFairy'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const regions = [{ id: 'head', x: .2, y: 0, width: .5, height: .3 }]

function setup(total = 13, reduced = false) {
  vi.useFakeTimers()
  const rule = Object.assign(new EventTarget(), { matches: reduced })
  vi.stubGlobal('matchMedia', () => rule)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let intersect!: (visible: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = visible => cb([{ isIntersecting: visible }])
    }
    observe() {}
    disconnect() {}
  })
  const paint = vi.fn()
  const released: number[] = []
  const reads: number[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: paint, clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  let sequence = 0
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    const n = sequence++
    const cells = rule.matches ? 1 : Math.min(6, total - (n * 6) % total)
    return { width: cells * 20, height: 10, close: () => released.push(n) }
  }))
  invoke.mockImplementation(async (command: string, options: {index: number; reduced: boolean}) => {
    if (command === 'read_pack_frame') return btoa('static')
    if (command !== 'read_pack_chunk') throw new Error('unexpected command')
    reads.push(options.index)
    return {
      png: options.reduced ? null : btoa('strip'), frameCount: total, fps: 10, perStrip: 6,
      frames: Math.min(6, total - options.index * 6), regions,
    }
  })
  const view = render(<PackFairy packId="demo" petId="codex" pose="idle" action="playing" size={100} />)
  return {
    view, paint, reads, released, rule, intersect,
    hide(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

it('renders at the declared fps, streams two strips at most and skips padded cells', async () => {
  const { view, paint, reads, released } = setup()
  await advance()
  const canvas = view.container.querySelector('canvas')!
  expect(invoke).toHaveBeenCalledWith('read_pack_frame', { packId: 'demo', action: 'playing' })
  expect(JSON.parse(canvas.dataset.regions!)).toEqual(regions)
  expect(canvas.dataset.aspect).toBe('2')
  expect(reads).toEqual([0, 1])
  expect(paint).toHaveBeenCalledOnce()
  await advance(599)
  expect(paint).toHaveBeenCalledTimes(6)
  expect(paint.mock.calls[5]?.slice(1)).toEqual([100, 0, 20, 10, 0, 25, 100, 50])
  expect(released).toEqual([])
  await advance(1)
  expect(reads).toEqual([0, 1, 2])
  expect(released).toEqual([0])
  await advance(600)
  expect(paint).toHaveBeenCalledTimes(13)
  expect(reads).toEqual([0, 1, 2, 0])
  expect(released).toEqual([0, 1])
  view.unmount()
  await advance(5000)
  expect(released).toEqual([0, 1, 2, 3])
  expect(paint).toHaveBeenCalledTimes(13)
})

it('reuses two strips for short loops and releases both while hidden', async () => {
  const { paint, reads, released, hide, intersect } = setup(12)
  await advance(2600)
  expect(paint).toHaveBeenCalledTimes(27)
  expect(reads).toEqual([0, 1])
  hide(true)
  await advance(5000)
  expect(paint).toHaveBeenCalledTimes(27)
  expect(released.sort()).toEqual([0, 1])
  intersect(false)
  hide(false)
  await advance(100)
  expect(reads).toEqual([0, 1])
  intersect(true)
  await advance()
  expect(reads).toEqual([0, 1, 0, 1])
  expect(paint).toHaveBeenCalledTimes(28)
})

it('shows one still for reduced motion and resumes after the preference changes', async () => {
  const { paint, reads, rule, released } = setup(12, true)
  await advance(5000)
  expect(paint).toHaveBeenCalledOnce()
  expect(released).toEqual([0])
  expect(reads).toEqual([0])
  expect(invoke).toHaveBeenLastCalledWith('read_pack_chunk', expect.objectContaining({ reduced: true }))
  rule.matches = false
  rule.dispatchEvent(new Event('change'))
  await advance(500)
  expect(paint).toHaveBeenCalledTimes(7)
})

it('stops polling on a missing strip and shows the approved first frame', async () => {
  const { paint, reads } = setup(13)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation((command: string, options: { index?: number }) => {
    if (command === 'read_pack_chunk' && options.index === 2) return Promise.reject(new Error('missing'))
    return original(command, options)
  })
  await advance(3000)
  expect(reads).toEqual([0, 1])
  expect(paint).toHaveBeenCalledTimes(13)
  expect(paint.mock.calls.at(-1)).toHaveLength(5)
})

it('A19 releases every decoded bitmap after 30 changes, hides and restores', async () => {
  const { view, paint, reads, released, hide } = setup(12)
  for (let i = 0; i < 30; i++) {
    view.rerender(<PackFairy packId={'round-' + i} petId="codex" pose="idle" size={256} />)
    await advance(350)
    hide(true)
    await advance(5000)
    const before = [paint.mock.calls.length, reads.length]
    await advance(5000)
    expect([paint.mock.calls.length, reads.length]).toEqual(before)
    expect(released.length).toBe(vi.mocked(createImageBitmap).mock.calls.length)
    expect(new Set(released).size).toBe(released.length)
    hide(false)
    await advance(100)
    expect(paint.mock.calls.length).toBeGreaterThan(before[0]!)
  }
  view.unmount()
  await advance()
  expect(released.length).toBe(vi.mocked(createImageBitmap).mock.calls.length)
  expect(vi.getTimerCount()).toBe(0)
})
