// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { abilityFor, standard, type Config } from './model'
import type { Cue } from './scene'
import { useLife, useLifeSettings } from './useLife'

const { invoke, events } = vi.hoisted(() => ({
  invoke: vi.fn(),
  events: new Map<string, () => Promise<void>>(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, notify: () => Promise<void>) => {
    events.set(event, notify)
    return () => { if (events.get(event) === notify) events.delete(event) }
  },
}))

const visual = defaults().pets[0]!
const waiting: Cue = { interaction: 9, segment: 0, role: 1, action: 'paper', start: null, duration: 2400 }
const empty = { now: 0, walking: false, pointer: null, cue: null }
const mine = { prefs: standard, ability: null, social: true, reduced: false, pauseUntil: 0 }
const frame: RenderFrame = {
  aspect: 1, rect: { x: .25, y: 0, width: .5, height: 1 }, regions: [],
  alphaAt: () => 255, copyTo: () => {},
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(async () => {
  cleanup()
  await Promise.resolve()
  events.clear()
  invoke.mockReset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mount(read: () => unknown, sample: () => unknown) {
  const root = { current: document.createElement('main') }
  const button = document.createElement('button')
  button.dataset.member = '0'
  const canvas = document.createElement('canvas')
  button.append(canvas)
  root.current.append(button)
  setFrame(canvas, frame)
  invoke.mockImplementation(async (name: string) => {
    if (name === 'my_life') return read()
    if (name === 'life_sample') return sample()
    throw new Error('Unexpected command ' + name)
  })
  const options = { root, visual, enabled: true, compatible: false, hidden: false, busy: false,
    original: { left: 5, top: 10, size: 200 } }
  const hook = renderHook(useLife, { initialProps: options })
  await act(async () => {})
  return {
    ...hook, options, canvas,
    samples: () => invoke.mock.calls.filter(([name]) => name === 'life_sample').map(([, data]) => data.sample),
  }
}

async function nextPoll() {
  await act(async () => { await vi.advanceTimersToNextTimerAsync() })
}

it('confirms only this segment, retries completion through native landing and refuses a busy relay', async () => {
  const playing = { ...waiting, start: 500 }
  const answer = vi.fn()
    .mockReturnValueOnce({ ...empty, cue: waiting })
    .mockReturnValueOnce({ ...empty, now: 1700, cue: playing })
    .mockReturnValueOnce({ ...empty, now: 2900, cue: playing })
    .mockReturnValueOnce({ ...empty, now: 3000, cue: playing })
    .mockReturnValueOnce({ ...empty, now: 3100, cue: { ...waiting, segment: 1, role: 0 } })
    .mockReturnValue(empty)
  const hook = await mount(() => mine, answer)
  expect(hook.result.current.reserved).toBe(true)
  expect(hook.result.current.scene).toBeUndefined()
  await nextPoll()
  expect(hook.result.current.scene?.action).toBe('playing')
  await nextPoll()
  expect(hook.result.current.scene).toBeUndefined()
  await nextPoll()
  await nextPoll()
  hook.rerender({ ...hook.options, busy: true })
  await nextPoll()
  expect(hook.samples().map(s => s.receipt)).toEqual([
    null, [9, 0, 'ready'], null, [9, 0, 'done'], [9, 0, 'done'], [9, 1, 'refuse'],
  ])
  expect(hook.result.current.reserved).toBe(false)
})

it('reports only local geometry, freezes the torso, refreshes the anchor and drops a lost frame', async () => {
  const settings = { ...mine, prefs: { ...standard, lift: true }, ability: abilityFor(visual) }
  const hook = await mount(() => settings, () => empty)
  const first = hook.samples()[0]
  expect(first).toMatchObject({ revision: visual.revision, busy: false, body: [73, 40, 64, 152],
    anchor: [105, 30], touch: 0 })
  expect(first).not.toHaveProperty('id')
  expect(first).not.toHaveProperty('label')
  setFrame(hook.canvas, { ...frame, rect: { x: 0, y: 0, width: 1, height: .5 } })
  hook.result.current.head()
  await nextPoll()
  expect(hook.samples()[1]).toMatchObject({ body: first.body, anchor: [105, 20], touch: 1 })
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples()[2]).toMatchObject({ body: null, anchor: null, busy: true })
})

it('stops at permission withdrawal and ignores late IPC from the previous opening', async () => {
  let finish!: (reply: unknown) => void
  const pending = new Promise(resolve => { finish = resolve })
  let paused = false
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, gaze: true, paused } }), () => pending)
  expect(hook.samples()).toHaveLength(1)
  paused = true
  await act(async () => { await events.get('desktop-life-changed')!() })
  await act(async () => {
    finish({ ...empty, pointer: [38, 82], cue: waiting })
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(hook.result.current.attention?.attention?.gaze).toBe(false)
  expect(hook.result.current.attention?.attention?.pointer).toBeNull()
  expect(hook.result.current.reserved).toBe(false)
  expect(hook.samples()).toHaveLength(1)
  hook.unmount()
  await Promise.resolve()
  expect(events.size).toBe(0)
})

it('wakes once from a timed pause, never polls a compatibility window, and stops when hidden', async () => {
  const hook = await mount(() => ({ ...mine, pauseUntil: 1_800_001_800 }), () => ({ ...empty, walking: true }))
  await act(async () => { await vi.advanceTimersByTimeAsync(1_799_999) })
  expect(hook.samples()).toHaveLength(0)
  await nextPoll()
  expect(hook.result.current.scene?.action).toBe('moving')
  expect(hook.samples()).toHaveLength(1)
  hook.rerender({ ...hook.options, compatible: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(hook.samples()).toHaveLength(1)
  hook.rerender({ ...hook.options, hidden: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(hook.samples()).toHaveLength(1)
  expect(hook.result.current.scene).toBeUndefined()
})

it('activates typing only for a permitted pet and refreshes the workbench after a settlement', async () => {
  const config: Config = { mode: 'off', revision: 2, memory: false, pauseUntil: 0,
    reduced: false, experimental: false, exclusions: [], abilities: {}, pets: {} }
  invoke.mockImplementation(async () => ({ config: { ...config }, pairs: [], storage: true }))
  const hook = renderHook(() => useLifeSettings(true, 1))
  await act(async () => {})
  expect(hook.result.current.typing).toBe(false)
  config.pets = { [visual.id]: { ...standard, typing: true } }
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(hook.result.current.typing).toBe(true)
  config.reduced = true
  await act(async () => { await events.get('partners-changed')!() })
  expect(hook.result.current.typing).toBe(false)
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(Array(3).fill('desktop_life'))
})

it('delivers an anonymous desktop beat without local typing, social or gaze permission', async () => {
  let desktopRhythm = true
  const hook = await mount(() => ({ ...mine, social: false, prefs: { ...standard, desktopRhythm } }),
    () => ({ ...empty, now: 350, beat: true }))
  expect(hook.result.current.attention?.attention).toMatchObject({
    desktopRhythm: true, typingPulse: 350, typing: false, pointer: null,
  })
  desktopRhythm = false
  await act(async () => { await events.get('desktop-life-changed')!() })
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(hook.samples()).toHaveLength(1)
  expect(hook.result.current.attention?.attention?.typingPulse).toBeUndefined()
})
