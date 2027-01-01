// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { beginDrag, type DragCheck } from './drag'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('devicePixelRatio', 1.5)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const fire = (type: string, pointerId = 1) => window.dispatchEvent(new PointerEvent(type, {
  pointerId, isPrimary: true, button: 0, buttons: 0, clientX: 16, clientY: 188, screenX: 1254, screenY: 568,
}))

function drag(captured = true) {
  let accept!: () => void
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(),
    interaction: vi.fn(async () => {}),
    drag: () => new Promise<void>(resolve => { accept = resolve }),
    watchMove: vi.fn(async (_callback: () => void) => vi.fn()),
    confirmDrag: vi.fn(async (_request: DragCheck): Promise<boolean | null> => false),
  } satisfies Desktop
  const done = vi.fn(), started = vi.fn()
  const cancel = beginDrag(host, done, { pointerId: 1, started }, { pointerId: 1, captured, anchor: [90, 90], revision: 2 })
  return { host, accept, done, started, cancel, move: host.watchMove.mock.calls[0]![0] }
}

it.each(['cancel', 'lost', 'blur', 'dpi', 'uncaptured', 'observed'])(
  'checks actual position without attempting a correction after %s', async mode => {
    const { host, done, move, accept } = drag(mode !== 'uncaptured')
    if (mode === 'cancel') fire('pointercancel')
    if (mode === 'lost') fire('lostpointercapture')
    if (mode === 'blur') window.dispatchEvent(new Event('blur'))
    if (mode === 'dpi') vi.stubGlobal('devicePixelRatio', 1.25)
    if (mode === 'observed') move()
    fire('pointerup', 2)
    fire('pointerup')
    accept()
    await vi.advanceTimersByTimeAsync(0)
    expect(host.confirmDrag).toHaveBeenCalledOnce()
    expect(host.confirmDrag.mock.calls[0]![0].sample).toBeUndefined()
    expect(done).toHaveBeenCalledWith('stationary', false)
    expect(host.interaction.mock.calls).toEqual([[true], [false]])
    expect(vi.getTimerCount()).toBe(0)
  },
)

it.each(['before', 'after'] as const)(
  'waits for the quiet check when capture is lost %s drag acceptance without a move or release', async when => {
    const { host, done, started, accept, move } = drag()
    if (when === 'before') fire('lostpointercapture')
    accept()
    await vi.advanceTimersByTimeAsync(40)
    if (when === 'after') fire('lostpointercapture')
    await vi.advanceTimersByTimeAsync(309)
    expect(host.confirmDrag).not.toHaveBeenCalled()
    expect(host.interaction.mock.calls).toEqual([[true]])
    await vi.advanceTimersByTimeAsync(1)
    expect(host.confirmDrag).toHaveBeenCalledWith({ schema: 1, revision: 2, grip: false, sample: undefined })
    expect(done).toHaveBeenCalledWith('stationary', false)
    // Queued callbacks after the quiet check cannot revive this drag.
    move()
    fire('pointerup')
    await vi.advanceTimersByTimeAsync(350)
    expect(host.confirmDrag).toHaveBeenCalledOnce()
    expect(done).toHaveBeenCalledOnce()
    expect(started).not.toHaveBeenCalled()
    expect(host.interaction.mock.calls).toEqual([[true], [false]])
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('uses one final check for a burst of OS moves without inferring a pointer release', async () => {
  const { host, done, started, move, accept } = drag()
  host.confirmDrag.mockResolvedValue(true)
  accept()
  await vi.advanceTimersByTimeAsync(1)
  expect(started).not.toHaveBeenCalled()
  for (let i = 0; i < 20; i++) { move(); await vi.advanceTimersByTimeAsync(20) }
  expect(host.confirmDrag).not.toHaveBeenCalled()
  expect(started).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(350)
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(host.confirmDrag.mock.calls[0]![0].sample).toBeUndefined()
  expect(done).toHaveBeenCalledWith(true, false)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['pointerup', 'lostpointercapture'])('ignores other contacts and stale replies after %s', async event => {
  const { host, done, started, accept, cancel } = drag()
  let finish!: (value: boolean) => void
  host.confirmDrag.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  accept()
  fire('pointerup', 3)
  await vi.advanceTimersByTimeAsync(50)
  expect(host.confirmDrag).not.toHaveBeenCalled()
  fire(event)
  await vi.advanceTimersByTimeAsync(event === 'pointerup' ? 0 : 300)
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(host.interaction.mock.calls).toEqual([[true]])
  cancel()
  finish(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).not.toHaveBeenCalled()
  expect(started).not.toHaveBeenCalled()
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['before', 'after'] as const)('releases the drag lock once when cancelled %s completion', async when => {
  const { host, done, accept, cancel } = drag()
  host.confirmDrag.mockResolvedValue(true)
  const off = await host.watchMove.mock.results[0]!.value
  if (when === 'before') cancel()
  accept()
  fire('pointerup')
  fire('pointerup')
  await vi.advanceTimersByTimeAsync(0)
  // The component can still hold the cleanup while awaiting tryDock.
  cancel()
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
  expect(off).toHaveBeenCalledOnce()
  expect(host.confirmDrag).toHaveBeenCalledTimes(when === 'before' ? 0 : 1)
  expect(done).toHaveBeenCalledTimes(when === 'before' ? 0 : 1)
  expect(vi.getTimerCount()).toBe(0)
})
