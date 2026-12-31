// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Fairy } from './Fairy'
import { builtinAdapter } from './builtin'
import { packAdapter } from './packAdapter'
import type { Adapter } from './renderer'
import { getFrame } from './frame'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('./drawFairy', () => ({ drawFairy: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('retires both players after hiding and keeps the 2D idle path offline through repeated changes', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  const observers = new Set<object>()
  vi.stubGlobal('IntersectionObserver', class {
    observe() { observers.add(this) }
    disconnect() { observers.delete(this) }
  })

  const players = new Set<AbortSignal>()
  const retired = vi.fn()
  function track(adapter: Adapter) {
    const start = adapter.start
    vi.spyOn(adapter, 'start').mockImplementation(input => {
      const player = start(input)
      players.add(input.signal)
      return {
        ...player,
        dispose() {
          retired(input.signal.aborted, players.delete(input.signal))
          player.dispose()
        },
      }
    })
  }
  track(builtinAdapter)
  track(packAdapter)
  let live = 0
  let decoded = 0
  vi.stubGlobal('createImageBitmap', async () => {
    decoded++
    live++
    return { width: 80, height: 40, close() { live-- } }
  })
  invoke.mockImplementation(async (cmd, { packId }) => {
    if (cmd === 'resolve_pack_action') return {
      resolvedAction: 'idle', regions: [], candidates: [{ kind: packId, assetId: 0,
        frameCount: 2, perStrip: 2, fps: 12, hasAudio: true }],
    }
    if (cmd === 'read_pack_strip') return testPng('strip', 2)
    if (cmd === 'read_pack_still') return testPng('still')
    throw new Error('unexpected command')
  })

  const a = vi.fn()
  const b = vi.fn()
  const scene = (packId: string | null) => <>
    <Fairy purpose="desktop" instanceId="codex" target="main" appearance="codex"
      size={96} pose="idle" packId={packId} onPaint={a} />
    <Fairy purpose="desktop" instanceId="antigravity" target="main" appearance="codex"
      size={128} pose="idle" packId={packId} onPaint={b} />
  </>
  const view = render(scene(null))
  const counts = () => [a.mock.calls.length, b.mock.calls.length]
  for (let i = 0; i < 3; i++) {
    for (const pack of [null, 'still', 'strip']) {
      view.rerender(scene(pack))
      await advance()
      expect(players.size).toBe(2)
      expect(observers.size).toBe(2)
      expect(live).toBe(pack === 'strip' ? 2 : 0)
      const first = counts()
      await advance(1000)
      for (const [index, count] of counts().entries()) {
        if (pack === 'still') expect(count).toBe(first[index])
        else expect(count).toBeGreaterThan(first[index]!)
      }
    }
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(5000)
    const idle = counts()
    expect(players.size).toBe(0)
    expect(live).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    for (const canvas of view.container.querySelectorAll('canvas')) expect(getFrame(canvas)).toBeNull()
    const reads = invoke.mock.calls.length
    await advance(10_000)
    expect(counts()).toEqual(idle)
    expect(invoke).toHaveBeenCalledTimes(reads)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await advance()
    expect(players.size).toBe(2)
    expect(counts()).toEqual(idle.map(n => n + 1))
  }
  view.unmount()
  await advance()
  expect(retired).toHaveBeenCalledTimes(24)
  expect(retired.mock.calls.every(([aborted, once]) => aborted && once)).toBe(true)
  expect(decoded).toBe(18)
  expect([players.size, observers.size, live, vi.getTimerCount()]).toEqual([0, 0, 0, 0])
  expect(context.mock.calls.every(([kind]) => kind === '2d')).toBe(true)
  expect(network).not.toHaveBeenCalled()
  expect(invoke.mock.calls.every(([cmd]) =>
    ['resolve_pack_action', 'read_pack_still', 'read_pack_strip'].includes(cmd))).toBe(true)
})

it('retires frozen and cached pages even when the visibility flag is unchanged', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  const paint = vi.fn()
  const view = render(<Fairy target="one" appearance="codex" size={96} pose="idle" onPaint={paint} />)
  for (const [target, hide, show] of [[document, 'freeze', 'resume'], [window, 'pagehide', 'pageshow']] as const) {
    target.dispatchEvent(new Event(hide))
    window.dispatchEvent(new Event('resize'))
    await advance(5000)
    const stopped = paint.mock.calls.length
    await advance(10_000)
    expect(paint).toHaveBeenCalledTimes(stopped)
    expect(vi.getTimerCount()).toBe(0)
    target.dispatchEvent(new Event(show))
    target.dispatchEvent(new Event(show))
    expect(paint).toHaveBeenCalledTimes(stopped + 1)
    expect(vi.getTimerCount()).toBe(1)
  }
  view.unmount()
  document.dispatchEvent(new Event('resume'))
  expect(vi.getTimerCount()).toBe(0)
})
