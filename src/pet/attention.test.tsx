// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { initialState } from '../psychology/engine'
import { builtinPresets } from '../psychology/presets'
import { resolvePsychology } from '../psychology/resolve'
import { avoidanceChance, gazeTarget, useAttention, type Attention, type AttentionHost } from './attention'

const member = { left: 20, top: 30, size: 100 }
const settings = { gaze: true, flee: false, typing: false, escape: false }
const idle = {
  blocked: false, compatible: false, grouped: false, hovered: false,
  pressed: { current: null as unknown }, revision: '1',
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture(input: Attention, state = idle) {
  const host: AttentionHost = { attention: input, evade: vi.fn(async () => {}) }
  const hook = renderHook(({ input, state }) => useAttention({ ...host, attention: input }, member, state),
    { initialProps: { input, state } })
  return {
    ...hook, evade: host.evade!,
    change(update: Partial<Attention>, next = state) {
      input = { ...input, ...update }
      state = next
      hook.rerender({ input, state })
    },
  }
}

it('normalizes each direction relative to the owner and ignores invalid or far samples', () => {
  const target = (x: number, y: number) => gazeTarget({ x, y }, member)
  expect(target(170, 74)).toEqual({ x: 1, y: 0 })
  expect(target(-30, 74)).toEqual({ x: -1, y: 0 })
  expect(target(70, 174)).toEqual({ x: 0, y: 1 })
  expect(target(70, -26)).toEqual({ x: 0, y: -1 })
  expect(target(71, 75)).toEqual({ x: 0, y: 0 })
  expect(target(800, 80)).toBeUndefined()
  expect(target(NaN, 74)).toBeUndefined()
  expect(gazeTarget(null, member)).toBeUndefined()
})

it('eases toward the cursor, relaxes on signal loss and cancels movement on pause', () => {
  const hook = fixture({ ...settings, pointer: { x: 170, y: 74 } })
  expect(hook.result.current.gaze!.x).toBeGreaterThan(0)
  expect(hook.result.current.gaze!.x).toBeLessThan(1)
  act(() => vi.advanceTimersByTime(800))
  expect(hook.result.current.gaze!.x).toBe(1)
  hook.change({ pointer: undefined })
  expect(hook.result.current.gaze!.x).toBeLessThan(1)
  act(() => vi.advanceTimersByTime(800))
  expect(hook.result.current.gaze).toBeUndefined()
  hook.change({ pointer: { x: 70, y: -26 } })
  hook.change({}, { ...idle, blocked: true })
  expect(hook.result.current.gaze).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
  hook.change({}, { ...idle, compatible: true })
  expect(hook.result.current.gaze).toBeUndefined()
})

const far = { pointer: { x: -100, y: 74 } }
const near = { pointer: { x: 0, y: 74 } }

it('rolls once on approach, including a miss, with a cooldown across fresh approaches', () => {
  const random = vi.spyOn(Math, 'random').mockReturnValueOnce(.8).mockReturnValue(0)
  const hook = fixture({ ...settings, gaze: false, flee: true, ...near })
  hook.change(far)
  hook.change(near)
  hook.change({ pointer: { x: 2, y: 74 } })
  expect(random).toHaveBeenCalledOnce()
  expect(hook.evade).not.toHaveBeenCalled()
  hook.change(far)
  hook.change(near)
  expect(hook.evade).toHaveBeenCalledExactlyOnceWith('flee')
  hook.change(far)
  hook.change(near)
  act(() => vi.advanceTimersByTime(25_001))
  hook.change({ pointer: { x: 3, y: 74 } })
  expect(hook.evade).toHaveBeenCalledOnce()
  hook.change(far)
  hook.change(near)
  expect(hook.evade).toHaveBeenCalledTimes(2)
})

it('never steals a grab, a click, a grouped window, or an unavailable movement path', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const hook = fixture({ ...settings, gaze: false, flee: true, ...far })
  for (const update of [{ blocked: true }, { grouped: true }, { compatible: true }, { hovered: true },
    { pressed: { current: {} } }, { revision: '2' }]) {
    hook.change(far, idle)
    hook.change(near, { ...idle, ...update })
  }
  hook.change(far, idle)
  hook.change({ pointer: { x: 70, y: 74 } })
  hook.change(far)
  hook.change({ ...near, flee: false })
  expect(hook.evade).not.toHaveBeenCalled()
})

it('consumes a drag once and cannot revive the old pointer when escape is re-enabled', () => {
  const draw = vi.spyOn(Math, 'random').mockReturnValueOnce(.9).mockReturnValue(0)
  const hook = fixture({ ...settings, escape: true })
  const drag = hook.result.current.escape!
  act(() => { drag.attempt(); drag.attempt() })
  expect(draw).toHaveBeenCalledOnce()
  act(() => { expect(drag.release(true)).toBe(false) })
  hook.change({ escape: false })
  hook.change({ escape: true })
  act(() => { drag.attempt(); expect(drag.release(true)).toBe(false) })
  expect(draw).toHaveBeenCalledOnce()
  const current = hook.result.current.escape!
  act(() => current.attempt())
  act(() => vi.advanceTimersByTime(30_000))
  act(() => { expect(current.release(true)).toBe(false) })
  expect(hook.evade).not.toHaveBeenCalled()
})

it('disallows escape movement after a live reduced-motion change', () => {
  const motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => motion)
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const hook = fixture({ ...settings, flee: true, ...far })
  motion.matches = true
  act(() => motion.dispatchEvent(new Event('change')))
  hook.change(near)
  expect(hook.evade).not.toHaveBeenCalled()
  expect(hook.result.current.gaze).toBeUndefined()
})

it('separates fixed, disabled and emotion-driven avoidance probabilities', () => {
  const module = builtinPresets[0]!.module
  const snapshot = {revision:1,enabled:true,module,local:{overrides:{
    flee:{mode:'fixed' as const,value:1},escape:{mode:'off' as const},
  }}}
  const state = initialState(module,'pet')
  const fixed = {...resolvePsychology(snapshot)!,state,snapshot,now:0}
  expect(avoidanceChance('flee',fixed)).toBe(1)
  expect(avoidanceChance('escape',fixed)).toBe(0)
  const follow = {...snapshot,local:{}}
  const dynamic = {...resolvePsychology(follow)!,state,snapshot:follow,now:0}
  const base = avoidanceChance('flee',dynamic)
  state.emotion.fear = 100
  expect(avoidanceChance('flee',dynamic)).toBeGreaterThan(base)
  expect(avoidanceChance('escape',fixed)).toBe(0)
  expect(avoidanceChance('flee')).toBe(.2)
  expect(avoidanceChance('escape')).toBe(.25)
})
