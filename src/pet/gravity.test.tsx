// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { FloatingPet } from './FloatingPet'
import { pets } from '../preview/model'
import { RuntimeEnvironment, pageEnvironment } from '../runtime/environment'
import { defaults } from '../profiles/model'
import { TossPreview, rehearse } from '../play/TossPreview'
import { beginGrip, useFlight, velocity, type Flight } from './gravity'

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
  evade.mockClear()
  placement.mockClear()
  control.mockClear()
  sampleLife.mockClear()
})

function sample(timeStamp: number, screenX: number, screenY = 0) {
  return { timeStamp, screenX, screenY }
}

it('limits velocity, forgets old samples and distinguishes stale motion from a quiet hold', () => {
  const samples = [sample(20, -500), sample(200, 100)]
  expect(velocity(samples, sample(250, 101))).toEqual([0, 0])
  expect(velocity(samples, sample(250, 160, -10))).toEqual([1200, -200])
  expect(velocity(samples, sample(250, -450))?.[0]).toBeCloseTo(-1800)
  expect(velocity(samples, sample(205, 150))).toBeUndefined()
  expect(velocity(samples, sample(199, 100))).toBeUndefined()
  expect(velocity(samples, sample(500, 100))).toEqual([0, 0])
  expect(velocity(samples, sample(500, 150))).toBeUndefined()
  expect(velocity(samples, sample(250, NaN))).toBeUndefined()
})

function pointer(type: string, timeStamp: number, changes: Partial<PointerEventInit> = {}) {
  const e = new PointerEvent(type, { bubbles: true, pointerId: 3, isPrimary: true, button: 0, buttons: 1, screenX: 5, ...changes })
  Object.defineProperty(e, 'timeStamp', { value: timeStamp })
  return e
}

async function start(first = pointer('pointermove', 10)) {
  const host = {
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => {}),
    drag: vi.fn(), watch: vi.fn(), show: vi.fn(), list: vi.fn(),
  } satisfies Desktop
  const done = vi.fn()
  const attempt = vi.fn()
  const precise = vi.fn()
  const cancel = beginGrip(host, { anchor: [12, 10], first }, 42, done, attempt, precise)
  await vi.advanceTimersByTimeAsync(0)
  return { host, done, attempt, cancel, precise }
}

it('waits for the captured primary pointer, drops the native lock, then emits just one release', async () => {
  const { done, host } = await start()
  expect(host.grip).toHaveBeenCalledWith([12, 10], 42)
  window.dispatchEvent(pointer('pointerup', 25, { pointerId: 4 }))
  await vi.advanceTimersByTimeAsync(500)
  expect(done).not.toHaveBeenCalled()
  window.dispatchEvent(pointer('pointerup', 60, { screenX: 60 }))
  window.dispatchEvent(pointer('pointerup', 61, { screenX: 80 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
  expect(done.mock.calls).toEqual([[true, true, [1100, 0]]])
  expect(host.drag).not.toHaveBeenCalled()
})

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
  expect(done.mock.calls).toEqual([[true, true, [0, 0]]])
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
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
    host.grip.mockImplementationOnce(() => new Promise<void>(() => {}))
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
  let finish!: (value: boolean) => void
  const launch = () => hook.result.current.launch((_v, _r, started) => {
    started(flight)
    return new Promise(resolve => { finish = resolve })
  }, [1000, 0], 1, land)
  act(launch)
  act(() => vi.advanceTimersByTime(140))
  expect(hook.result.current.frame?.action).toBe('touched')
  if (outcome === 'retire') hook.rerender('b')
  if (outcome === 'supersede') act(hook.result.current.stop)
  if (outcome === 'timeout') act(() => vi.advanceTimersByTime(6000))
  await act(async () => finish(outcome !== 'cancel'))
  act(() => vi.advanceTimersByTime(10_000))
  expect(land.mock.calls).toEqual(outcome === 'land' ? [[true]] : [])
  expect(hook.result.current.frame).toBeUndefined()
})

it('rehearses locally with a still result for reduced motion and no desktop gesture or voice', () => {
  const events = vi.spyOn(window, 'postMessage')
  render(<TossPreview pet={defaults().pets[0]!} still />)
  fireEvent.change(screen.getByLabelText('试抛预设'), { target: { value: 'glide' } })
  fireEvent.click(screen.getByText('开始试抛'))
  expect(screen.getByText(/轻轻落地/)).toBeTruthy()
  expect(events).not.toHaveBeenCalled()
  for (const preset of ['heavy', 'spring', 'glide', 'normal'] as const) {
    const route = rehearse(preset, 1450, 580)
    expect(route.length).toBeLessThanOrEqual(401)
    expect(route.at(-1)?.y).toBe(0)
    expect(route.every(frame => Math.abs(frame.x) <= 550 && frame.y >= 0 && frame.y <= 600)).toBe(true)
  }
})

it.each(['quick', 'long', 'reduced', 'shift', 'solo', 'group', 'gentle', 'edge', 'fast edge'])('arbitrates one release for %s drag', async mode => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: mode === 'reduced' }))
  const visual = defaults().pets[0]!
  if (mode === 'group') visual.group = { mode: 'free', copies: [1] }
  const host: Desktop = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => {}),
    toss: vi.fn(async (_v, _revision, started) => { started(flight); return true }),
  }
  if (mode === 'solo' || mode === 'group') {
    host.solo = { visual, exit: vi.fn() }
    if (mode === 'solo') delete host.toss
  }
  if (mode.endsWith('edge')) {
    const point = { monitor: 'one', x: 0, y: .4 }
    host.edge = vi.fn(async () => ({ point, before: point, right: false, gap: 6 }))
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
  const captured = ['long', 'quick', 'gentle', 'edge', 'fast edge'].includes(mode)
  expect(host.drag).toHaveBeenCalledTimes(captured ? 0 : 1)
  expect(placement).toHaveBeenNthCalledWith(1, captured)
  expect(placement).toHaveBeenLastCalledWith(false)
  expect(evade).toHaveBeenCalledTimes(mode === 'long' ? 1 : 0)
  if (host.toss) expect(host.toss).toHaveBeenCalledTimes(['quick', 'gentle', 'fast edge'].includes(mode) ? 1 : 0)
  if (mode === 'gentle') expect(host.toss).toHaveBeenCalledWith([0, 0], expect.any(Number), expect.any(Function))
  if (mode === 'edge') expect(screen.getByRole('main').dataset.peek).toBe('left')
  if (mode === 'fast edge') expect(screen.getByRole('main').dataset.peek).toBeUndefined()
  if (mode === 'quick') expect(screen.getByText('晕乎乎的…')).toBeTruthy()
})

it('uses the recent direction after a turn, and forgets speed after settling or jitter', () => {
  expect(velocity([sample(0, 0), sample(60, 100)], sample(100, 52, 16))).toEqual([-1200, 400])
  expect(velocity([sample(0, 0), sample(35, 100)], sample(95, 101))).toEqual([0, 0])
  expect(velocity([sample(0, 30), sample(48, 31)], sample(50, 29))).toEqual([0, 0])
})

it('holds one quota recoil across bounces but immediately yields to the actual landing', async () => {
  const hook = renderHook(useFlight, { initialProps: 'quota' })
  let finish!: (ok: boolean) => void
  let update!: (next: Flight) => void
  const land = vi.fn()
  act(() => hook.result.current.launch((_v, _r, fire) => {
    update = fire
    return new Promise(resolve => { finish = resolve })
  }, [0, -950], 9, land))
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
  await act(async () => finish(true))
  expect(hook.result.current.frame).toBeUndefined()
  expect(land).toHaveBeenCalledOnce()
})

it('uses confirmed flight progress, suppresses stale collisions and keeps one round through landing', async () => {
  const hook = renderHook(useFlight, { initialProps: 'launch' })
  let finish!: (ok: boolean) => void
  let update!: (next: Flight) => void
  const land = vi.fn()
  act(() => hook.result.current.launch((_v, _r, onFrame) => {
    update = onFrame
    return new Promise(resolve => { finish = resolve })
  }, [0, -950], 9, land))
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
  await act(async () => finish(true))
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
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => {}),
    toss: async (_v, _revision, started) => {
      started({ ...flight, hard: mode === 'hard', progress: { falling: true, hits: 0, step: 1 } })
      return new Promise(resolve => { window.setTimeout(() => resolve(true), 150) })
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
