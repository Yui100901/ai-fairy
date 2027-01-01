// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { FloatingPet } from './FloatingPet'
import { pets } from '../preview/model'
import { RuntimeEnvironment, pageEnvironment } from '../runtime/environment'
import { defaults } from '../profiles/model'
import { TossPreview } from '../play/TossPreview'
import { beginGrip, useFlight, velocity, type Flight } from './gravity'

const stimulate = vi.hoisted(() => vi.fn(async (_visual: unknown, kind: string) =>
  ({ revision:1, single:{ avoid:kind==='attention.drag' } })))
vi.mock('../psychology/bridge', () => ({ stimulate }))
vi.mock('../psychology/useMind', () => ({ useWindowMind: () => ({status:'ready',mind:{revision:1}}), useActivity: vi.fn() }))
const placement = vi.hoisted(() => vi.fn())
const evade = vi.hoisted(() => vi.fn(async () => {}))
const control = vi.hoisted(() => vi.fn(async (_action: unknown) => {}))
const sampleLife = vi.hoisted(() => vi.fn((_args: { flying: boolean; busy: boolean }) => {}))
vi.mock('../social/useLife', () => ({ useMyLife: () => undefined, useLife: (args: { flying: boolean; busy: boolean }) => {
  sampleLife(args)
  return { placement, gravity: true, head: vi.fn(), attention: { attention: { escape: true }, evade }, control }
} }))
vi.mock('../appearance/Fairy', () => ({
  Fairy: ({ action, sourceId }: { action: string; sourceId?: string }) => <canvas data-action={action} data-source={sourceId} />,
}))
vi.mock('./gesture', async importOriginal => ({ ...await importOriginal<typeof import('./gesture')>(), memberHit: () => ({ zone: 'head', member: 0, grip: { x: .5, y: .5 } }) }))
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  stimulate.mockClear()
  evade.mockClear()
  placement.mockClear()
  control.mockClear()
  sampleLife.mockClear()
})

function sample(timeStamp: number, screenX: number, screenY = 0) {
  return { timeStamp, screenX, screenY }
}

it('reports raw pointer velocity, forgets old samples and distinguishes stale motion from a quiet hold', () => {
  const samples = [sample(20, -500), sample(200, 100)]
  expect(velocity(samples, sample(250, 101))).toEqual([20, 0])
  expect(velocity(samples, sample(250, 160, -10))).toEqual([1200, -200])
  expect(velocity(samples, sample(250, -450))?.[0]).toBeCloseTo(-11000)
  expect(velocity(samples, sample(205, 150))).toBeUndefined()
  expect(velocity(samples, sample(199, 100))).toBeUndefined()
  expect(velocity(samples, sample(500, 100))).toEqual([0, 0])
  expect(velocity(samples, sample(500, 150))).toBeUndefined()
  expect(velocity(samples, sample(250, NaN))).toBeUndefined()
  expect(velocity(samples, sample(NaN, 100))).toBeUndefined()
  expect(velocity([sample(NaN, 100)], sample(250, 100))).toBeUndefined()
})

function pointer(type: string, timeStamp: number, changes: Partial<PointerEventInit> = {}) {
  const e = new PointerEvent(type, { bubbles: true, pointerId: 3, isPrimary: true, button: 0, buttons: 1, screenX: 5, ...changes })
  Object.defineProperty(e, 'timeStamp', { value: timeStamp })
  return e
}

const grant = (revision: number, fast = true) => ({ schema: 1 as const, requestId: 7, revision, fast })
async function start(first = pointer('pointermove', 10)) {
  const host = {
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => null),
    releaseGrip: vi.fn(async (_speed, revision) => grant(revision)),
    drag: vi.fn(), watch: vi.fn(), show: vi.fn(), list: vi.fn(),
  } satisfies Desktop
  const done = vi.fn()
  const attempt = vi.fn()
  const precise = vi.fn()
  const cancel = beginGrip(host, { anchor: [12, 10], first }, 42, done, attempt, precise)
  await vi.advanceTimersByTimeAsync(0)
  return { host, done, attempt, cancel, precise }
}

it.each(['same tick', 'short', 'boundary', 'moved again', 'moving', 'backward', 'out of order', 'nonfinite',
  'missing', 'unsupported', 'unchanged', 'shift', 'dpi', 'hidden', 'pressed', 'truncated'])(
  'keeps short placements conditional on a stable sample and native confirmation (%s)', async mode => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    const { done, host } = await start()
    const confirmDrag = vi.fn(async () => mode === 'unsupported' ? null : mode !== 'unchanged')
    if (mode !== 'missing') Object.assign(host, { confirmDrag })
    host.releaseGrip.mockResolvedValue(grant(42, false))
    if (mode === 'dpi') vi.stubGlobal('devicePixelRatio', 1)
    if (mode === 'hidden') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    if (mode === 'moved again') window.dispatchEvent(pointer('pointermove', 13, { screenY: 2 }))
    if (mode === 'out of order') window.dispatchEvent(pointer('pointermove', 9))
    if (mode === 'truncated') for (let i = 0; i < 32; i++) window.dispatchEvent(pointer('pointermove', 13))
    const elapsed = mode === 'same tick' ? 0 : mode === 'backward' ? -1 : mode === 'boundary' ? 8 : 7
    const up = pointer('pointerup', 10 + elapsed, {
      buttons: mode === 'pressed' ? 1 : 0, shiftKey: mode === 'shift', screenX: mode === 'moving' ? 6 : 5,
    })
    if (mode === 'nonfinite') Object.defineProperty(up, 'screenY', { value: NaN })
    window.dispatchEvent(up)
    await vi.advanceTimersByTimeAsync(0)
    if (['same tick', 'short', 'boundary'].includes(mode)) {
      expect(host.releaseGrip).toHaveBeenCalledExactlyOnceWith([0, 0], 42)
      expect(done).toHaveBeenCalledExactlyOnceWith(true, true, grant(42, false))
    } else {
      expect(host.releaseGrip).not.toHaveBeenCalled()
      expect(host.interaction).toHaveBeenLastCalledWith(false)
      expect(done.mock.calls[0]?.[1]).toBe(false)
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('waits for the captured primary pointer, drops the native lock, then emits just one release', async () => {
  const { done, host } = await start()
  expect(host.grip).toHaveBeenCalledWith([12, 10], 42)
  window.dispatchEvent(pointer('pointerup', 25, { pointerId: 4 }))
  await vi.advanceTimersByTimeAsync(500)
  expect(done).not.toHaveBeenCalled()
  window.dispatchEvent(pointer('pointerup', 60, { screenX: 60 }))
  window.dispatchEvent(pointer('pointerup', 61, { screenX: 80 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.interaction.mock.calls).toEqual([[true]])
  expect(host.releaseGrip.mock.calls).toEqual([[[1100, 0], 42]])
  expect(done.mock.calls).toEqual([[true, true, grant(42)]])
  expect(host.drag).not.toHaveBeenCalled()
})

it.each(['placed', 'unchanged', 'shift', 'blur', 'cancel', 'stale'])(
  'closes the early-release race before the grip lock arrives (%s)', async mode => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    let lock!: () => void
    const host = {
      interaction: vi.fn(async (_active: boolean) => {}),
      grip: vi.fn(), releaseGrip: vi.fn(async () => grant(2, false)), drag: vi.fn(),
      confirmDrag: vi.fn(async () => mode !== 'unchanged'), watch: vi.fn(), show: vi.fn(), list: vi.fn(),
    } satisfies Desktop
    host.interaction.mockImplementationOnce(() => new Promise(resolve => { lock = resolve }))
    if (mode === 'stale') host.confirmDrag.mockRejectedValueOnce('已换装')
    const done = vi.fn(), started = vi.fn()
    const end = { clientX: 28, clientY: 38.666687, screenX: 1266, screenY: 418.666687 }
    const first = pointer('pointermove', 568450, end)
    const cancel = beginGrip(host, { anchor: [90, 90], first }, 2, done, undefined, undefined, started)
    window.dispatchEvent(pointer('pointermove', 568468, end))
    window.dispatchEvent(pointer('pointerup', 568472, { ...end, buttons: 0, shiftKey: mode === 'shift' }))
    window.dispatchEvent(pointer('lostpointercapture', 568474))
    if (mode === 'blur') window.dispatchEvent(new Event('blur'))
    if (mode === 'cancel') cancel()
    lock()
    await vi.advanceTimersByTimeAsync(0)
    expect(host.grip).not.toHaveBeenCalled()
    expect(host.drag).not.toHaveBeenCalled()
    if (mode === 'blur' || mode === 'cancel') expect(host.confirmDrag).not.toHaveBeenCalled()
    else expect(host.confirmDrag).toHaveBeenCalledWith({ schema: 1, revision: 2, grip: true,
      sample: { anchor: [90, 90], local: [28, 38.666687], scale: 1.5, at: expect.any(Number) } })
    if (mode === 'placed') {
      expect(host.releaseGrip).toHaveBeenCalledWith([0, 0], 2)
      expect(done).toHaveBeenCalledWith(true, true, grant(2, false))
      expect(started).toHaveBeenCalledOnce()
    } else {
      expect(host.releaseGrip).not.toHaveBeenCalled()
      expect(started).not.toHaveBeenCalled()
      expect(host.interaction).toHaveBeenLastCalledWith(false)
      if (mode === 'cancel') expect(done).not.toHaveBeenCalled()
      else if (mode === 'shift') expect(done).toHaveBeenCalledWith(true, false, undefined)
      else expect(done.mock.calls[0]?.slice(0, 2)).toEqual([false, false])
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)

it.each(['first', 'after placement', 'back to start'])(
  'ignores a grip sample taken after button-up (%s)', async mode => {
    let reply!: (held: boolean) => void
    const host = {
      interaction: vi.fn(async (_active: boolean) => {}),
      grip: vi.fn(async () => true), releaseGrip: vi.fn(async () => grant(2)),
      confirmDrag: vi.fn(async () => mode === 'after placement'),
      drag: vi.fn(), watch: vi.fn(), show: vi.fn(), list: vi.fn(),
    } satisfies Desktop
    if (mode !== 'first') host.grip.mockResolvedValueOnce(true)
    host.grip.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
    const done = vi.fn(), started = vi.fn()
    beginGrip(host, { anchor: [10, 10], first: pointer('pointermove', 10) }, 2, done, undefined, undefined, started)
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(pointer('pointermove', 24, { screenX: 20 }))
    if (mode === 'after placement') {
      reply(false)
      await vi.advanceTimersByTimeAsync(0)
      window.dispatchEvent(pointer('pointermove', 29, { screenX: 30 }))
    }
    window.dispatchEvent(pointer('pointerup', 36, { screenX: 45, buttons: 0 }))
    if (mode !== 'after placement') reply(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toHaveBeenCalledTimes(mode === 'first' ? 0 : 1)
    expect(host.grip).toHaveBeenCalledTimes(mode === 'first' ? 1 : 2)
    expect(host.confirmDrag).toHaveBeenCalledOnce()
    if (mode === 'after placement') {
      expect(host.releaseGrip).toHaveBeenCalledOnce()
      expect(done).toHaveBeenCalledWith(true, true, grant(2))
    } else {
      expect(host.releaseGrip).not.toHaveBeenCalled()
      expect(host.interaction).toHaveBeenLastCalledWith(false)
      expect(done).toHaveBeenCalledWith(false, false, undefined)
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('keeps an established primary grip past the watchdog until a real release', async () => {
  const button = document.createElement('button')
  Object.assign(button, { hasPointerCapture: (id: number) => id === 3 })
  const first = pointer('pointermove', 10)
  button.dispatchEvent(first)
  const { host, done, attempt } = await start(first)
  await vi.advanceTimersByTimeAsync(30_010)
  expect(done).not.toHaveBeenCalled()
  expect(host.interaction.mock.calls).toEqual([[true]])
  window.dispatchEvent(pointer('pointermove', 30_020, { screenX: 60 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.grip).toHaveBeenCalledTimes(2)
  window.dispatchEvent(pointer('pointerup', 30_080, { screenX: 60 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.releaseGrip.mock.calls).toEqual([[[0, 0], 42]])
  expect(done.mock.calls).toEqual([[true, true, grant(42)]])
  expect(host.interaction.mock.calls).toEqual([[true]])
  expect(attempt).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['silent loss', 'lostpointercapture', 'stalled move'])('unlocks a renewed grip on %s without a late throw', async cause => {
  const button = document.createElement('button')
  const captured = vi.fn(() => true)
  Object.assign(button, { hasPointerCapture: captured })
  const first = pointer('pointermove', 10)
  button.dispatchEvent(first)
  const { host, done } = await start(first)
  await vi.advanceTimersByTimeAsync(30_010)
  expect(done).not.toHaveBeenCalled()
  if (cause === 'lostpointercapture') window.dispatchEvent(pointer(cause, 30_020))
  else if (cause === 'silent loss') captured.mockReturnValue(false)
  else {
    host.grip.mockImplementationOnce(() => new Promise<null>(() => {}))
    window.dispatchEvent(pointer('pointermove', 30_020))
  }
  if (cause !== 'lostpointercapture') await vi.advanceTimersByTimeAsync(30_010)
  expect(done.mock.calls).toEqual([[true, false]])
  window.dispatchEvent(pointer('pointerup', 60_100, { screenX: 60 }))
  expect(done).toHaveBeenCalledOnce()
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['blur', 'pointercancel', 'lostpointercapture', 'shift', 'timeout'])('never throws after %s', async cause => {
  const { done, host } = await start()
  if (cause === 'timeout') await vi.advanceTimersByTimeAsync(30_000)
  else if (cause !== 'shift') window.dispatchEvent(pointer(cause, 40))
  window.dispatchEvent(pointer('pointerup', 60, { screenX: 60, shiftKey: cause === 'shift' }))
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledOnce()
  expect(done.mock.calls[0]?.[1]).toBe(false)
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
})

const flight: Flight = { ms: 900, impacts: [130, 650], spin: 360, hard: true, glide: false }
it.each(['land', 'cancel', 'retire', 'supersede', 'timeout'])('only the last confirmed native ticket may land (%s)', async outcome => {
  const hook = renderHook(useFlight, { initialProps: 'a' })
  const land = vi.fn()
  let finish!: (value: { status: 'landed' | 'cancelled' }) => void
  const launch = () => hook.result.current.launch((_v, _r, started) => {
    started(flight)
    return new Promise(resolve => { finish = resolve })
  }, grant(1), 1, land)
  act(launch)
  act(() => vi.advanceTimersByTime(140))
  expect(hook.result.current.frame?.action).toBe('moving') // A predicted impact is not confirmation.
  if (outcome === 'retire') hook.rerender('b')
  if (outcome === 'supersede') act(hook.result.current.stop)
  if (outcome === 'timeout') act(() => vi.advanceTimersByTime(6000))
  await act(async () => finish({ status: outcome === 'cancel' ? 'cancelled' : 'landed' }))
  act(() => vi.advanceTimersByTime(10_000))
  expect(land.mock.calls).toEqual(outcome === 'land' ? [[true]] : [])
  expect(hook.result.current.frame).toBeUndefined()
})

it('degrades explicitly in a browser without a native or WASM solver', () => {
  const events = vi.spyOn(window, 'postMessage')
  render(<TossPreview pet={defaults().pets[0]!} still />)
  expect(screen.getByText(/没有同源物理计算模块/)).toBeTruthy()
  expect(screen.queryByText('开始试抛')).toBeNull()
  expect(events).not.toHaveBeenCalled()
})

it.each(['quick', 'long', 'reduced', 'shift', 'solo', 'group', 'gentle', 'edge', 'fast edge', 'peek edge', 'stop edge'])('arbitrates one release for %s drag', async mode => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: mode === 'reduced' }))
  const visual = defaults().pets[0]!
  if (mode === 'group') visual.group = { mode: 'free', copies: [1] }
  const host: Desktop = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => null),
    releaseGrip: async (_speed, revision) => grant(revision, !['gentle', 'edge'].includes(mode)),
    toss: vi.fn(async (_v, _revision, started) => { started(flight); return { status: 'landed' as const } }),
  }
  if (mode === 'solo' || mode === 'group') {
    host.solo = { visual, exit: vi.fn() }
    if (mode === 'solo') delete host.toss
  }
  if (mode.endsWith('edge')) {
    const point = { monitor: 'one', x: 0, y: .4 }
    const edge = { point, before: point, right: false, gap: 0 }
    if (mode === 'peek edge' || mode === 'stop edge') {
      localStorage.setItem('ai-fairy:dock:v1:' + pets[0].id, JSON.stringify({ mode: 'free', side: 'right', snap: 'free' }))
      host.toss = vi.fn<NonNullable<Desktop['toss']>>(async (_v, _revision, start) => {
        start(flight)
        return mode === 'peek edge' ? { status: 'entered', edge, requestId: 1 } : { status: 'stopped', right: false }
      })
    }
    host.edge = vi.fn(async () => edge)
    host.status = async () => ({ mode: 'desktop', canPosition: true, tray: false })
  }
  await act(async () => { render(<FloatingPet pet={pets[0]} host={host} />) })
  const touch = screen.getByLabelText('摸摸小白的头')
  Object.assign(touch, { hasPointerCapture: () => true })
  fireEvent(touch, pointer('pointerdown', 10, { clientX: 80, clientY: 80, shiftKey: mode === 'shift' }))
  fireEvent(touch, pointer('pointermove', 20, { clientX: 102, clientY: 80 }))
  await act(async () => { await vi.advanceTimersByTimeAsync(mode === 'long' ? 1250 : 20) })
  fireEvent(touch, pointer('pointerup', 65, { screenX: ['gentle', 'edge'].includes(mode) ? 8 : 62 }))
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  const captured = ['long', 'quick', 'gentle', 'edge', 'fast edge', 'peek edge', 'stop edge'].includes(mode)
  expect(host.drag).toHaveBeenCalledTimes(captured ? 0 : 1)
  expect(placement).toHaveBeenNthCalledWith(1, captured)
  expect(placement).toHaveBeenLastCalledWith(false)
  expect(stimulate.mock.calls.filter(([,kind])=>kind==='attention.drag')).toHaveLength(mode === 'long' ? 1 : 0)
  expect(evade).toHaveBeenCalledTimes(mode === 'long' ? 1 : 0)
  if (host.toss) expect(host.toss).toHaveBeenCalledTimes(['quick', 'gentle', 'fast edge', 'peek edge', 'stop edge'].includes(mode) ? 1 : 0)
  if (mode === 'gentle') expect(host.toss).toHaveBeenCalledWith(expect.objectContaining({ fast: false }), expect.any(Number), expect.any(Function))
  if (mode === 'edge' || mode === 'peek edge') expect(screen.getByRole('main').dataset.peek).toBe('left')
  if (mode === 'peek edge' || mode === 'stop edge') {
    expect(screen.queryByText('晕乎乎的…')).toBeNull()
    expect(screen.queryByText('落地啦')).toBeNull()
    if (mode === 'stop edge') expect(screen.getByRole('main').dataset.peek).toBeUndefined()
    expect(vi.mocked(host.edge!).mock.calls.every(([req]) => req.op === 'read')).toBe(true)
  }
  if (mode === 'fast edge') expect(screen.getByRole('main').dataset.peek).toBeUndefined()
  if (mode === 'quick') expect(screen.getByText('晕乎乎的…')).toBeTruthy()
})

it.each([false, true].flatMap(regrab => [230, 1800].flatMap(ms =>
  [false, true].map(swallowed => ({ regrab, ms, swallowed })))))
('keeps Shift placement after a late receipt (regrab $regrab, $ms ms, swallowed up $swallowed)', async ({ regrab, ms, swallowed }) => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
  let complete: (() => void) | undefined
  const stop = vi.fn()
  const watchMove = vi.fn(async (_moved: () => void) => stop)
  const host: Desktop = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), watchMove, drag: vi.fn(async () => {}),
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => null),
    releaseGrip: vi.fn(async (_speed, revision) => grant(revision, false)),
    toss: vi.fn<NonNullable<Desktop['toss']>>(async (_grant, _revision, started) => {
      started({ ...flight, progress: { falling: true, hits: 0, step: 1 } })
      return new Promise(resolve => { complete = () => resolve({ status: 'landed' }) })
    }),
  }
  const send = vi.fn()
  const env = { ...pageEnvironment, channel: () => ({ postMessage: send, close() {} }) as unknown as BroadcastChannel }
  render(<RuntimeEnvironment.Provider value={env}><FloatingPet pet={pets[0]} host={host} /></RuntimeEnvironment.Provider>)
  const button = screen.getByLabelText('摸摸小白的头')
  Object.assign(button, { hasPointerCapture: () => true })
  const input = (type: string, clientX: number, shiftKey = false) =>
    fireEvent(button, pointer(type, performance.now(), { clientX, clientY: 80, shiftKey, screenX: clientX }))
  if (regrab) {
    input('pointerdown', 50)
    input('pointermove', 118)
    await advance(170)
    input('pointerup', 118)
    await advance(230)
    expect(host.toss).toHaveBeenCalledOnce()
  }
  // On regrab Shift is pressed *after* catching the falling pet, before moving.
  input('pointerdown', 50, !regrab)
  await advance(120)
  input('pointermove', 63, true)
  await advance(0)
  expect(control).toHaveBeenCalledTimes(Number(regrab))
  expect(host.drag).toHaveBeenCalledOnce()
  // Windows sends move notifications while it owns the drag. Keep the
  // placement lock through the slow path, even when startDragging resolved.
  for (let i = 0; i < 10; i++) {
    await advance(ms / 10)
    watchMove.mock.calls[0]![0]()
  }
  await advance(180)
  expect(host.interaction).toHaveBeenLastCalledWith(true)
  if (!swallowed) input('pointerup', 63, true)
  await advance(swallowed ? 170 : 0)
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  expect(stop).toHaveBeenCalledOnce()
  await act(async () => complete?.())
  await advance(6300)
  expect(host.releaseGrip).toHaveBeenCalledTimes(Number(regrab))
  expect(host.toss).toHaveBeenCalledTimes(Number(regrab))
  expect(send.mock.calls.filter(([msg]) => msg.scene === 'land')).toHaveLength(0)
  expect(evade).not.toHaveBeenCalled()
})

it('uses the recent direction after a turn, and forgets speed after settling or jitter', () => {
  expect(velocity([sample(0, 0), sample(60, 100)], sample(100, 52, 16))).toEqual([-1200, 400])
  expect(velocity([sample(0, 0), sample(35, 100)], sample(95, 101))).toEqual([0, 0])
  expect(velocity([sample(0, 30), sample(48, 31)], sample(50, 29))).toEqual([-20, 0])
})

it('holds one quota recoil across bounces but immediately yields to the actual landing', async () => {
  const hook = renderHook(useFlight, { initialProps: 'quota' })
  let finish!: (value: { status: 'landed' }) => void
  let update!: (next: Flight) => void
  const land = vi.fn()
  act(() => hook.result.current.launch((_v, _r, fire) => {
    update = fire
    return new Promise(resolve => { finish = resolve })
  }, grant(9), 9, land))
  const emit = (step: number) => act(() => update({
    ...flight, progress: { step, quota: true, falling: true, hits: step },
  }))
  emit(1)
  act(() => vi.advanceTimersByTime(400))
  emit(2)
  expect(hook.result.current.frame?.phase).toBe('collision')
  act(() => vi.advanceTimersByTime(251))
  expect(hook.result.current.frame?.phase).toBe('falling')
  emit(3)
  expect(hook.result.current.frame?.phase).toBe('falling')
  await act(async () => finish({ status: 'landed' }))
  expect(hook.result.current.frame).toBeUndefined()
  expect(land).toHaveBeenCalledOnce()
})

it('uses confirmed flight progress, suppresses stale collisions and keeps one round through landing', async () => {
  const hook = renderHook(useFlight, { initialProps: 'launch' })
  let finish!: (value: { status: 'landed' }) => void
  let update!: (next: Flight) => void
  const land = vi.fn()
  act(() => hook.result.current.launch((_v, _r, onFrame) => {
    update = onFrame
    return new Promise(resolve => { finish = resolve })
  }, grant(9), 9, land))
  const emit = (step: number, falling: boolean, hits: number) => {
    act(() => update({ ...flight, progress: { step, falling, hits } }))
  }
  emit(1, false, 0)
  const round = hook.result.current.frame!.round
  act(() => vi.advanceTimersByTime(710))
  expect(hook.result.current.frame).toMatchObject({ phase: 'airborne', round })
  emit(2, true, 0)
  expect(hook.result.current.frame?.phase).toBe('falling')
  emit(4, false, 1)
  emit(2, true, 0)
  expect(hook.result.current.frame?.phase).toBe('collision')
  act(() => vi.advanceTimersByTime(101))
  expect(hook.result.current.frame?.phase).toBe('airborne')
  emit(4, false, 1)
  expect(hook.result.current.frame?.phase).toBe('airborne')
  emit(5, true, 1)
  expect(land).not.toHaveBeenCalled()
  await act(async () => finish({ status: 'landed' }))
  expect(hook.result.current.landing).toEqual({ round, phase: 'land-hard' })
  emit(6, true, 2)
  act(() => vi.advanceTimersByTime(300))
  expect(hook.result.current.landing).toEqual({ round, phase: 'dizzy' })
  expect(hook.result.current.frame).toBeUndefined()
  expect(land.mock.calls).toEqual([[true]])
  hook.rerender('replacement')
  expect(hook.result.current.landing).toBeUndefined()
})

it.each(['soft', 'hard', 'grab', 'seat'] as const)('renders the selected pack on a native %s release without a late generic pose', async mode => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  const sent = vi.fn()
  const bus = { postMessage: sent, close() {}, onmessage: (_: { data: object }) => {} }
  const visual = { ...defaults().pets[0]!, packId: 'demo-pack' }
  const host: Desktop = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(),
    profiles: { visual: async () => visual, list: vi.fn(), watch: async () => () => {}, update: vi.fn(), recover: vi.fn() },
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => null),
    releaseGrip: async (_speed, revision) => grant(revision),
    toss: async (_v, _revision, started) => {
      started({ ...flight, hard: mode === 'hard', progress: { falling: true, hits: 0, step: 1 } })
      return new Promise(resolve => { window.setTimeout(() => resolve({ status: 'landed' }), 150) })
    },
  }
  const env = { ...pageEnvironment, channel: () => bus as unknown as BroadcastChannel }
  await act(async () => { render(<RuntimeEnvironment.Provider value={env}>
    <FloatingPet pet={pets[0]} host={host} />
  </RuntimeEnvironment.Provider>) })
  const button = screen.getByLabelText('摸摸小白的头')
  const key = () => button.querySelector('canvas')?.dataset.action
  Object.assign(button, { hasPointerCapture: () => true })
  fireEvent(button, pointer('pointerdown', 0, { clientX: 50, clientY: 50 }))
  fireEvent(button, pointer('pointermove', 10, { clientX: 62, clientY: 50 }))
  await act(async () => vi.advanceTimersByTimeAsync(10))
  fireEvent(button, pointer('pointerup', 60, { screenX: 60 }))
  await act(async () => vi.advanceTimersByTimeAsync(10))
  expect(key()).toBe('interaction:falling')
  expect(button.querySelector('canvas')?.dataset.source).toBe('builtin')
  const event = sent.mock.calls.find(([msg]) => msg.type === 'interaction' && msg.stage === 'falling')![0]
  sampleLife.mockClear()
  act(() => bus.onmessage({ data: {
    type: 'show', message: '准备落地！', member: 0, action: 'idle', textOnly: true,
    interactionId: event.eventId, expires: Date.now() + 3500,
  } }))
  // The caption should not turn the next life sample into a cancellation.
  expect(sampleLife.mock.calls.at(-1)?.[0]).toMatchObject({ flying: true, busy: false })
  expect(screen.getByRole('status').textContent).toBe('准备落地！')
  expect(key()).toBe('interaction:falling')
  if (mode === 'grab') fireEvent(button, pointer('pointerdown', 80, { clientX: 52, clientY: 51 }))
  await act(async () => vi.advanceTimersByTimeAsync(150))
  const lands = () => sent.mock.calls.filter(([msg]) => msg.scene === 'land')
  if (mode === 'grab') {
    expect(control.mock.calls).toEqual([[{ regrab: { revision: visual.revision } }]])
    expect(key()).toBe('idle')
    expect(lands()).toHaveLength(0)
    return
  }
  if (mode === 'seat') {
    expect(key()).toBe('interaction:land-soft')
    fireEvent(button, pointer('pointerdown', 240, { clientX: 52, clientY: 51 }))
    expect(control).not.toHaveBeenCalled()
    expect(lands()).toHaveLength(1)
    return
  }
  const show = (id: string, message: string) => act(() => bus.onmessage({ data: {
    type: 'show', message, member: 0, action: 'restored', landingEventId: id, expires: Date.now() + 3500,
  } }))
  show(lands()[0]![0].eventId, '落地啦')
  show('stale', '过期台词')
  expect(screen.getByText('落地啦')).toBeTruthy()
  expect(key()).toBe('interaction:land-' + mode)
  act(() => vi.advanceTimersByTime(310))
  expect(key()).toBe(mode === 'hard' ? 'interaction:dizzy' : 'interaction:land-soft')
  act(() => vi.advanceTimersByTime(610))
  expect(screen.getByText('落地啦')).toBeTruthy()
  expect(key()).toBe('idle')
  expect(lands()).toHaveLength(1)
})


it('retires a placement hint when the user switches to precision during a captured drag', async () => {
  const { precise, done } = await start()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }))
  window.dispatchEvent(pointer('pointermove', 40, { shiftKey: true }))
  expect(precise).toHaveBeenCalledOnce()
  window.dispatchEvent(pointer('pointerup', 60, { screenX: 60 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledWith(true, false, undefined)
})

it.each(['entered', 'stopped', 'caught', 'cancelled', 'blocked', 'landed'] as const)(
  'settles only the native outcome without duplicate landing feedback (%s)', async status => {
    const hook = renderHook(useFlight, { initialProps: 'a' })
    const land = vi.fn(), settle = vi.fn()
    const point = { monitor: 'one', x: 0, y: .4 }
    const edge = { before: point, point, right: false, gap: 0 }
    const result = status === 'entered' ? { status, edge, requestId: 1 } : status === 'stopped'
      ? { status, right: false, reason: '两屏接缝，已在原侧停下' } : { status }
    await act(async () => hook.result.current.launch(async (_v, _r, start) => {
      if (status !== 'blocked') start(flight)
      return result
    }, grant(1), 1, land, settle))
    expect(hook.result.current.frame).toBeUndefined()
    expect(land).toHaveBeenCalledTimes(status === 'landed' ? 1 : 0)
    expect(settle.mock.calls).toEqual(['entered', 'stopped', 'blocked'].includes(status) ? [[result]] : [])
    if (status === 'stopped') expect(hook.result.current.notice).toContain('接缝')
    if (status === 'blocked') expect(hook.result.current.notice).toContain('原处')
    act(() => vi.advanceTimersByTime(4000))
    expect(hook.result.current.notice).toBe('')
    if (status !== 'landed') expect(hook.result.current.landing).toBeUndefined()
  })

it('ignores a late side receipt after re-grab or a size change', async () => {
  for (const mode of ['re-grab', 'resize']) {
    const hook = renderHook(useFlight, { initialProps: 'one' })
    const settle = vi.fn(), land = vi.fn()
    let finish!: () => void
    act(() => hook.result.current.launch((_v, _r, start) => {
      start(flight)
      return new Promise(resolve => { finish = () => resolve({ status: 'stopped', right: true }) })
    }, grant(1), 1, land, settle))
    if (mode === 'resize') hook.rerender('two')
    else act(hook.result.current.stop)
    await act(async () => finish())
    expect(settle).not.toHaveBeenCalled()
    expect(land).not.toHaveBeenCalled()
    expect(hook.result.current.frame).toBeUndefined()
    hook.unmount()
  }
})

it('unlocks once if hidden after a system drag while the snap check is pending', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  const interaction = vi.fn(async (_active: boolean) => {})
  const edge = vi.fn<NonNullable<Desktop['edge']>>(() => new Promise(() => {}))
  const host: Desktop = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), interaction, edge,
    drag: vi.fn(async () => {}), confirmDrag: vi.fn(async () => true),
    status: async () => ({ mode: 'desktop', canPosition: true, tray: false }),
  }
  await act(async () => { render(<FloatingPet pet={pets[0]} host={host} />) })
  const touch = screen.getByLabelText('摸摸小白的头')
  Object.assign(touch, { hasPointerCapture: () => true })
  fireEvent(touch, pointer('pointerdown', 10, { clientX: 80, clientY: 80 }))
  fireEvent(touch, pointer('pointermove', 20, { clientX: 102, clientY: 80 }))
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
  const beforeRelease = edge.mock.calls.length
  fireEvent(touch, pointer('pointerup', 40, { clientX: 102, clientY: 80, buttons: 0 }))
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(host.drag).toHaveBeenCalledOnce()
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(interaction.mock.calls).toEqual([[true], [false]])
  expect(edge.mock.calls.slice(beforeRelease)).toEqual([[{ op: 'read' }]])
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(400)
  })
  expect(interaction.mock.calls).toEqual([[true], [false]])
  expect(host.confirmDrag).toHaveBeenCalledOnce()
})
