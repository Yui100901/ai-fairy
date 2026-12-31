// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readMask } from '../pet/hitMap'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { abilityFor, standard, type Config } from './model'
import type { Cue } from './scene'
import { useLife, useLifeSettings, useMyLife } from './useLife'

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

async function mount(read: () => unknown, sample: () => unknown, initial = frame) {
  const root = { current: document.createElement('main') }
  const button = document.createElement('button')
  button.dataset.member = '0'
  const canvas = document.createElement('canvas')
  button.append(canvas)
  root.current.append(button)
  setFrame(canvas, initial)
  invoke.mockImplementation(async (name: string) => {
    if (name === 'my_life') return read()
    if (name === 'life_sample') return sample()
    throw new Error('Unexpected command ' + name)
  })
  const options: Parameters<typeof useLife>[0] = { root, visual, enabled: true, compatible: false, hidden: false, busy: false, holdPerch: false, flying: false,
    original: { left: 5, top: 10, size: 200 } }
  const hook = renderHook((args: Parameters<typeof useLife>[0]) =>
    useLife({ ...args, settings: useMyLife(args.visual, args.enabled && !args.hidden) }), { initialProps: options })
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

it('waits for a visible frame and reports each authorized segment once on the existing channel', async () => {
  const playing = { ...empty, now: 600, cue: { ...waiting, start: 500 } }
  const answer = vi.fn().mockReturnValueOnce({ ...empty, cue: waiting }).mockReturnValue(playing)
  const hook = await mount(() => mine, answer)
  answer.mockImplementationOnce(() => {
    // The renderer invalidates an outgoing clip before decoding its replacement.
    setFrame(hook.canvas, null)
    return playing
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(32) })
  expect(hook.samples()[1].receipt).toEqual([9, 0, 'ready'])
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
  setFrame(hook.canvas, frame)
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
  setFrame(hook.canvas, frame)
  await nextPoll()
  expect(hook.samples()[2].firstFrame).toEqual({ interaction: 9, segment: 0, start: 500, at: 620 })
  await nextPoll()
  expect(hook.samples()[3].firstFrame).toBeUndefined()
  expect(hook.samples().filter(s => s.firstFrame)).toHaveLength(1)
})

it('does not take a frame from a busy opening or a retired visual', async () => {
  const hook = await mount(() => mine, () => ({ ...empty, now: 525, cue: { ...waiting, start: 500 } }))
  hook.rerender({ ...hook.options, busy: true })
  await nextPoll()
  expect(hook.samples()[1].firstFrame).toBeUndefined()
  expect(hook.samples()[1].receipt).toEqual([9, 0, 'refuse'])
  hook.unmount()
  setFrame(hook.canvas, frame)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(hook.samples()).toHaveLength(2)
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

it('keeps a running ticket while changing the next wall policy, but still revokes gravity', async () => {
  let prefs = { ...standard, gravity: true }
  const hook = await mount(() => ({ ...mine, prefs }), () => empty)
  hook.rerender({ ...hook.options, flying: true })
  const snapshot = hook.result.current.prefs
  prefs = { ...prefs, sideImpact: 'peek' }
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(hook.result.current.prefs).toBe(snapshot)
  expect(hook.result.current.gravity).toBe(true)
  prefs = { ...prefs, gravity: false }
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(hook.result.current.gravity).toBe(false)
})

it('keeps a reservation, frozen torso and pending receipt through another pet’s settings refresh', async () => {
  let x = .25
  const read = vi.fn(() => ({ ...mine, prefs: { ...standard, lift: true }, ability: { ...abilityFor(visual), x } }))
  const hook = await mount(read, () => ({ ...empty, cue: waiting }))
  const prefs = hook.result.current.prefs
  const initial = hook.samples()[0]
  setFrame(hook.canvas, { ...frame, rect: { x: 0, y: 0, width: 1, height: 1 } })
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(read).toHaveBeenCalledTimes(2)
  expect(hook.result.current.prefs).toBe(prefs)
  expect(hook.result.current.reserved).toBe(true)
  expect(hook.samples()).toHaveLength(1)
  await nextPoll()
  expect(hook.samples()[1]).toMatchObject({ body: initial.body, receipt: [9, 0, 'ready'] })
  x = .75
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(hook.samples()[2]).toMatchObject({ anchor: [155, 30], receipt: null })
})

it('resumes at the pause deadline even when a notification and the timer read identical settings', async () => {
  const paused = { ...mine, pauseUntil: 1_800_000_001 }
  const hook = await mount(() => paused, () => empty)
  await act(async () => { await vi.advanceTimersByTimeAsync(950) })
  await act(async () => { await events.get('desktop-life-changed')!() })
  expect(hook.samples()).toHaveLength(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(110) })
  expect(hook.samples()).toHaveLength(1)
})

it('reads fresh settings and discards old receipts after hiding, reopening or changing revisions', async () => {
  const read = vi.fn(() => ({ ...mine, prefs: { ...standard } }))
  const hook = await mount(read, () => ({ ...empty, cue: waiting }))
  hook.rerender({ ...hook.options, hidden: true })
  expect(hook.result.current.reserved).toBe(false)
  expect(hook.result.current.prefs).toBeUndefined()
  await act(async () => { hook.rerender(hook.options) })
  await nextPoll()
  const revision = visual.revision + 1
  await act(async () => { hook.rerender({ ...hook.options, visual: { ...visual, revision } }) })
  expect(read).toHaveBeenCalledTimes(3)
  expect(hook.samples().map(s => s.receipt)).toEqual([null, null, [9, 0, 'ready'], null])
  expect(hook.samples().at(-1).revision).toBe(revision)
})

it('refuses a reservation when the current renderer has lost its frame', async () => {
  const hook = await mount(() => mine, () => ({ ...empty, cue: waiting }))
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples()[1]).toMatchObject({ busy: true, receipt: [9, 0, 'refuse'] })
})

it('tolerates a brief clip switch but requires a current frame to acknowledge landing', async () => {
  const cue = { ...waiting, start: 500 }
  const answer = vi.fn()
    .mockReturnValueOnce({ ...empty, now: 600, cue })
    .mockReturnValue({ ...empty, now: 3000, cue })
  const hook = await mount(() => mine, answer)
  await nextPoll()
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples()[2]).toMatchObject({ busy: false, receipt: null })
  setFrame(hook.canvas, frame)
  await nextPoll()
  expect(hook.samples()[3].receipt).toEqual([9, 0, 'done'])
})

it('refuses after a sustained frame loss instead of confirming from a frozen torso', async () => {
  const cue = { ...waiting, start: 500 }
  const hook = await mount(() => mine, () => ({ ...empty, now: 1500, cue }))
  await nextPoll()
  setFrame(hook.canvas, { ...frame, rect: { ...frame.rect, width: 0 } })
  await nextPoll()
  await act(async () => { await vi.advanceTimersByTimeAsync(340) })
  expect(hook.samples().at(-1)).toMatchObject({ busy: false, receipt: null })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ busy: true, receipt: [9, 0, 'refuse'] })
})

it('never credits a relay segment that skipped all of its playing frames', async () => {
  const cue = { ...waiting, start: 500 }
  const answer = vi.fn()
    .mockReturnValueOnce({ ...empty, now: 600, cue })
    .mockReturnValueOnce({ ...empty, now: 3000, cue })
    .mockReturnValue({ ...empty, now: 6000, cue: { ...cue, start: 3100, segment: 1 } })
  const hook = await mount(() => mine, answer)
  await nextPoll()
  await nextPoll()
  await nextPoll()
  expect(hook.samples().map(s => s.receipt)).toEqual([null, null, [9, 0, 'done'], [9, 1, 'refuse']])
})

it('enables local caresses without a desktop poll and revokes them on mute, reduce or pause', async () => {
  let grant = { muted: false, reduced: false, paused: false }
  const hook = await mount(() => ({ ...mine, ...grant, social: false,
    prefs: { ...standard, caress: true, paused: grant.paused } }), () => empty)
  expect(hook.result.current.attention?.attention?.caress).toBe(true)
  for (const change of [{ muted: true }, { reduced: true }, { paused: true }]) {
    grant = { muted: false, reduced: false, paused: false, ...change }
    await act(async () => { await events.get('desktop-life-changed')!() })
    expect(hook.result.current.attention?.attention?.caress).toBe(false)
  }
  expect(hook.samples()).toHaveLength(0)
})

it('samples a gravity-only pet without social mode and retains the body across a clip swap', async () => {
  const hook = await mount(() => ({ ...mine, social: false, prefs: { ...standard, gravity: true } }), () => empty)
  expect(hook.result.current.gravity).toBe(true)
  const body = hook.samples()[0].body
  expect(body).not.toBeNull()
  hook.rerender({ ...hook.options, flying: true })
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples()[1]).toMatchObject({ body, busy: false })
  hook.rerender({ ...hook.options, compatible: true })
  expect(hook.result.current.gravity).toBe(false)
})

it('emits the single loss of support even when all other presentation fields are unchanged', async () => {
  const result = vi.fn().mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, fall: true, now: 123, drop: { schema: 1, requestId: 9, revision: visual.revision, fast: false } }).mockReturnValue(empty)
  const hook = await mount(() => ({ ...mine, social: false, prefs: { ...standard, gravity: true, perch: true } }), result)
  expect(hook.result.current.lost).toBeUndefined()
  await nextPoll()
  expect(hook.result.current.lost).toMatchObject({ requestId: 9, fast: false })
  await nextPoll()
  expect(hook.result.current.lost).toBeUndefined()
})

it('keeps precise placement through idle terrain passes until a normal drag', async () => {
  const hook = await mount(() => ({ ...mine, social: false, prefs: { ...standard, perch: true } }), () => empty)
  expect(hook.result.current.perch).toBe(true)
  hook.result.current.precise.current = true
  await nextPoll()
  await nextPoll()
  expect(hook.samples().slice(1)).toEqual([expect.objectContaining({ precise: true }), expect.objectContaining({ precise: true })])
  hook.result.current.precise.current = false
  await nextPoll()
  expect(hook.samples().at(-1)).not.toHaveProperty('precise')
})

it('holds the existing silhouette through playback and its idle frame gap only', async () => {
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true } }), () => empty)
  const body = hook.samples()[0].body
  hook.rerender({ ...hook.options, busy: true, holdPerch: true })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ busy: true, body, holdPerch: true })
  setFrame(hook.canvas, null)
  hook.rerender(hook.options)
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ busy: true, body, holdPerch: true })
  setFrame(hook.canvas, frame)
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ busy: false, body })
  expect(hook.samples().at(-1)).not.toHaveProperty('holdPerch')
  hook.rerender({ ...hook.options, busy: true })
  await nextPoll()
  expect(hook.samples().at(-1)).not.toHaveProperty('holdPerch')
  hook.result.current.precise.current = true
  hook.rerender({ ...hook.options, busy: true, holdPerch: true })
  await nextPoll()
  expect(hook.samples().at(-1)).not.toHaveProperty('holdPerch')
})

it('tracks real climb and jump direction without treating ordinary following as walking along a ledge', async () => {
  const moving = { ...empty, walking: true }
  const answer = vi.fn().mockReturnValueOnce(moving)
    .mockReturnValueOnce({ ...moving, ledge: { climb: true, side: null } })
    .mockReturnValueOnce({ ...moving, ledge: { climb: false, side: 'left' } })
    .mockReturnValueOnce({ ...moving, ledge: { climb: false, side: 'right' } })
    .mockReturnValue(empty)
  const hook = await mount(() => ({ ...mine, social: false, prefs: { ...standard, perch: true } }), answer)
  expect(hook.result.current.ledge).toBeUndefined()
  await nextPoll()
  expect(hook.result.current.ledge).toBe('interaction:ledge-climb')
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples().at(-1)?.busy).toBe(false)
  expect(hook.result.current.ledge).toBe('interaction:ledge-jump-left')
  setFrame(hook.canvas, frame)
  await nextPoll()
  expect(hook.result.current.ledge).toBe('interaction:ledge-jump-right')
  await nextPoll()
  expect(hook.result.current.ledge).toBeUndefined()
})

it('keeps a menu support, sends the chosen contact once and ignores stale controls after detaching', async () => {
  const standing = { ...empty, support: { edge: 'bottom', pose: 'stand', anchor: 1 } }
  const answer = vi.fn().mockReturnValue(standing)
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true } }), answer)
  const held = { ...hook.options, busy: true, holdPerch: true }
  hook.rerender(held)
  await nextPoll()
  expect(hook.result.current.support?.edge).toBe('bottom')
  hook.result.current.choosePerch('sit', .64)
  hook.rerender(hook.options)
  answer.mockReturnValue({ ...empty, support: { edge: 'bottom', pose: 'sit', anchor: .64 } })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ perchAction: 'sit', sitAnchor: .64 })
  const box = hook.samples()[0].body
  expect(hook.result.current.baseline).toBeCloseTo((box[1] - 10 + .64 * box[3]) / 200)
  setFrame(hook.canvas, null)
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ body: box, busy: false })
  expect(hook.samples().at(-1)).not.toHaveProperty('perchAction')
  setFrame(hook.canvas, frame)
  hook.result.current.choosePerch('leave')
  answer.mockReturnValue(empty)
  await nextPoll()
  expect(hook.samples().at(-1).perchAction).toBe('leave')
  expect(hook.result.current.support).toBeUndefined()
  hook.result.current.choosePerch('stand')
  await nextPoll()
  expect(hook.samples().at(-1)).not.toHaveProperty('perchAction')
})

it('limits placement hints to live drag samples and clears commands on takeover', async () => {
  const active = { ...empty, support: { edge: 'top', pose: 'stand', anchor: 1 } }
  const answer = vi.fn().mockReturnValue(active)
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true, gravity: true } }), answer)
  hook.result.current.choosePerch('sit', .65)
  hook.result.current.placement(true)
  hook.rerender({ ...hook.options, busy: true })
  answer.mockReturnValue({ ...empty, target: 'bottom' })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ busy: true, placement: true })
  expect(hook.result.current.target).toBe('bottom')
  expect(hook.result.current.support).toBeUndefined()
  hook.result.current.placement(false)
  hook.rerender(hook.options)
  await nextPoll()
  expect(hook.result.current.target).toBeUndefined()
  expect(hook.samples().at(-1)).not.toHaveProperty('placement')
  expect(hook.samples().some(s => s.perchAction)).toBe(false)
})

it.each([{ fixed: true }, { paused: true }, { perch: false }])('never enables a support under %j', async change => {
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true, ...change } }),
    () => ({ ...empty, support: { edge: 'top', pose: 'sit', anchor: .7 } }))
  expect(hook.result.current.perch).toBe(false)
  expect(hook.result.current.support).toBeUndefined()
})

it.each(['top', 'bottom'])('walks only on an acknowledged %s support, holding the contact through the menu', async edge => {
  const support = { edge, pose: 'stand', anchor: 1 }
  const idle = { ...empty, support }
  const move = (side: string) => ({ ...idle, walking: true, ledge: { climb: false, walk: true, side } })
  const answer = vi.fn().mockReturnValue(idle)
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true, followEdge: false, walkEdge: false } }), answer)
  const base = hook.result.current.baseline
  for (const side of ['left', 'right'] as const) {
    hook.rerender({ ...hook.options, busy: true, holdPerch: true })
    expect(hook.result.current.stride).toBeUndefined()
    answer.mockReturnValue(idle)
    await nextPoll()
    hook.result.current.choosePerch(side)
    hook.rerender(hook.options)
    answer.mockReturnValue(move(side))
    await nextPoll()
    expect(hook.samples().at(-1).perchAction).toBe(side)
    expect(hook.result.current.ledge).toBe('interaction:ledge-walk-' + side)
    expect(hook.result.current.baseline).toBe(base)
    expect(hook.result.current.scene?.action).toBe('moving')
    expect(hook.result.current.stride).toBe(side)
    await nextPoll()
    expect(hook.samples().at(-1)).not.toHaveProperty('perchAction')
  }
  hook.result.current.choosePerch('stop')
  answer.mockReturnValue(idle)
  await nextPoll()
  expect(hook.samples().at(-1).perchAction).toBe('stop')
  expect(hook.result.current.ledge).toBeUndefined()
  answer.mockReturnValue({ ...empty, fall: true, drop: { schema: 1, requestId: 10, revision: visual.revision, fast: false } })
  await nextPoll()
  expect(hook.result.current.support).toBeUndefined()
  expect(hook.result.current.stride).toBeUndefined()
  expect(hook.result.current.lost).toMatchObject({ requestId: 10, fast: false })
})

it('distinguishes automatic reversal from a jump and a blocked endpoint under the same clock', async () => {
  const support = { edge: 'top', pose: 'stand', anchor: 1 }
  const answer = vi.fn().mockReturnValue({ ...empty, support, walking: true, ledge: { walk: true, side: 'left', climb: false } })
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true, walkEdge: true } }), answer)
  expect(hook.result.current.stride).toBe('left')
  answer.mockReturnValue({ ...empty, support: { ...support, walkBlocked: true } })
  await nextPoll()
  expect(hook.result.current.support?.walkBlocked).toBe(true)
  expect(hook.result.current.stride).toBeUndefined()
  answer.mockReturnValue({ ...empty, support, walking: true, ledge: { walk: true, side: 'right', climb: false } })
  await nextPoll()
  expect(hook.result.current.stride).toBe('right')
  answer.mockReturnValue({ ...empty, walking: true, ledge: { side: 'right', climb: false } })
  await nextPoll()
  expect(hook.result.current.ledge).toBe('interaction:ledge-jump-right')
  expect(hook.result.current.stride).toBeUndefined()
  answer.mockReturnValue({ ...empty, walking: true, ledge: { walk: true, side: 'right', climb: false } })
  await nextPoll()
  expect(hook.result.current.ledge).toBeUndefined()
  expect(hook.result.current.stride).toBeUndefined()
})


it('does not freeze the collision body at the temporary video poster size', async () => {
  function image(columns: number, placeholder: boolean): RenderFrame {
    const data = new Uint8ClampedArray(10 * 10 * 4)
    for (let y = 0; y < 10; y++) for (let x = 0; x < columns; x++) data[(y * 10 + x) * 4 + 3] = 255
    return { ...frame, placeholder, mask: () => ({ data, width: 10, height: 10 }) }
  }
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, perch: true } }), () => empty, image(1, true))
  expect(hook.samples()[0]).toMatchObject({ busy: true, body: null, anchor: null })
  setFrame(hook.canvas, image(8, false))
  await nextPoll()
  expect(hook.samples().at(-1).body).toEqual([5, 10, 160, 200])
})

it.each(['poster', 'fallback', 'video'])('acknowledges only confirmed media for %s', async kind => {
  const playing = { ...empty, now: 600, cue: { ...waiting, start: 500 } }
  const answer = vi.fn().mockReturnValueOnce({ ...empty, cue: waiting }).mockReturnValue(playing)
  const hook = await mount(() => mine, answer)
  answer.mockImplementationOnce(() => {
    setFrame(hook.canvas, { ...frame, placeholder: true })
    return playing
  })
  await nextPoll()
  await nextPoll()
  expect(hook.samples().at(-1).firstFrame).toBeUndefined()
  if (kind !== 'poster') {
    setFrame(hook.canvas, { ...frame, placeholder: false, fallback: kind === 'fallback' ? '静态图' : undefined })
  }
  for (let now = 685; now <= 3100; now += 85) {
    answer.mockReturnValue({ ...playing, now })
    await nextPoll()
  }
  const samples = hook.samples()
  expect(samples.filter(s => s.firstFrame)).toHaveLength(kind === 'poster' ? 0 : 1)
  expect(samples.some(s => s.receipt?.[2] === 'done')).toBe(kind !== 'poster')
  expect(samples.some(s => s.receipt?.[2] === 'refuse')).toBe(kind === 'poster')
})

const hanging = 'interaction:ledge-hang'
const grip: RenderFrame = {
  ...frame, mask: () => ({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 }),
  interaction: { request: hanging, selected: hanging, media: '精灵图', markers: [
    { id: 'left-hand', x: .2, y: .22, atMs: 0 }, { id: 'right-hand', x: .8, y: .22, atMs: 1 },
  ] },
}
const terrain = { ...mine, prefs: { ...standard, perch: true } }
it.each(['top', 'bottom'])('requires both painted hands on the %s edge, retains during the menu and lets go if lost', async edge => {
  const support = { edge, pose: 'stand', anchor: 1 }
  const answer = vi.fn().mockReturnValue({ ...empty, support })
  const hook = await mount(() => terrain, answer, { ...grip, interaction: undefined })
  act(() => hook.result.current.choosePerch('hang'))
  expect(hook.result.current.tryingHang).toBe(true)
  await nextPoll()
  expect(hook.samples().at(-1).perchAction).toBe('stop')
  setFrame(hook.canvas, { ...grip, placeholder: true })
  await nextPoll()
  expect(hook.samples().at(-1).hangHands).toBeUndefined()
  setFrame(hook.canvas, grip)
  answer.mockReturnValue({ ...empty, support: { ...support, pose: 'hang', anchor: .22 } })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ perchAction: 'hang', hangHands: [[.2, .22], [.8, .22]] })
  expect(hook.result.current.tryingHang).toBe(false)
  hook.rerender({ ...hook.options, busy: true, holdPerch: true })
  setFrame(hook.canvas, null)
  await act(async () => { await vi.advanceTimersByTimeAsync(900) })
  expect(hook.samples().at(-1).holdPerch).toBe(true)
  hook.rerender(hook.options)
  await nextPoll()
  setFrame(hook.canvas, grip)
  await nextPoll()
  expect(hook.samples().at(-1).perchAction).toBeUndefined()
  setFrame(hook.canvas, frame)
  await nextPoll()
  await nextPoll()
  answer.mockReturnValue(empty)
  await nextPoll()
  expect(hook.samples().at(-1).perchAction).toBe('leave')
  expect(hook.result.current.support).toBeUndefined()
  expect(hook.samples().filter(s => s.hangHands)).toHaveLength(1)
})

it('ends the trial on missing contacts, a blocked placement, a drag or a new profile', async () => {
  const support = { edge: 'top', pose: 'stand', anchor: 1 }
  const answer = vi.fn().mockReturnValue({ ...empty, support })
  const hook = await mount(() => terrain, answer, { ...grip, interaction: undefined })
  act(() => hook.result.current.choosePerch('hang'))
  setFrame(hook.canvas, { ...grip, interaction: { ...grip.interaction!, selected: 'core:idle' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(2300) })
  expect(hook.result.current.perchNote).toContain('双手接点')
  expect(hook.samples().some(s => s.hangHands)).toBe(false)
  act(() => hook.result.current.choosePerch('hang'))
  await nextPoll()
  setFrame(hook.canvas, grip)
  answer.mockReturnValue({ ...empty, support: { ...support, blocked: true } })
  await nextPoll()
  expect(hook.result.current.tryingHang).toBe(false)
  expect(hook.result.current.support).toMatchObject({ pose: 'stand', blocked: true })
  act(() => hook.result.current.choosePerch('hang'))
  act(() => hook.result.current.placement(true))
  await nextPoll()
  expect(hook.result.current.tryingHang).toBe(false)
  act(() => hook.result.current.choosePerch('hang'))
  hook.rerender({ ...hook.options, visual: { ...visual, revision: visual.revision + 1 } })
  await nextPoll()
  expect(hook.result.current.tryingHang).toBe(false)
  expect(hook.samples().filter(s => s.hangHands)).toHaveLength(1)
})

it('takes climb and jump baselines from native movement without a resting support', async () => {
  const moving = { ...empty, walking: true }
  const answer = vi.fn().mockReturnValue({ ...moving, ledge: { side: null, climb: true, anchor: .25 } })
  const hook = await mount(() => terrain, answer)
  const box = hook.samples()[0].body
  expect(hook.result.current.baseline).toBeCloseTo((box[1] - 10 + .25 * box[3]) / 200)
  answer.mockReturnValue({ ...moving, ledge: { side: 'right', climb: false, anchor: 1 } })
  await nextPoll()
  expect(hook.result.current.baseline).toBeCloseTo((box[1] - 10 + box[3]) / 200)
  answer.mockReturnValue(empty)
  await nextPoll()
  expect(hook.result.current.baseline).toBeUndefined()
})

it('invites once from a busy original and never reissues an interrupted or muted round', async () => {
  const settings = { ...mine, muted: false, prefs: { ...standard, goodnight: true } }
  const hook = await mount(() => ({ ...settings }), () => empty)
  expect(hook.samples().at(-1).night).toEqual({})
  const sleeping = { ...hook.options, busy: true, sleepTurn: 7 }
  hook.rerender(sleeping)
  await nextPoll()
  await nextPoll()
  expect(hook.samples().slice(-2).map(s => s.night)).toEqual([{ turn: 7, enter: true }, { turn: 7, enter: false }])
  hook.rerender({ ...sleeping, sleepBlocked: true })
  await nextPoll()
  expect(hook.samples().at(-1).night).toBeUndefined()
  hook.rerender(sleeping)
  await nextPoll()
  expect(hook.samples().at(-1).night).toEqual({ turn: 7, enter: false })
  await act(async () => { settings.muted = true; await events.get('desktop-life-changed')!() })
  hook.rerender({ ...sleeping, sleepTurn: 8 })
  await nextPoll()
  expect(hook.samples().at(-1).night).toBeUndefined()
  await act(async () => { settings.muted = false; await events.get('desktop-life-changed')!() })
  await nextPoll()
  expect(hook.samples().at(-1).night?.enter).not.toBe(true)
})

it('requires a real first frame and discards a late goodnight after a local interruption', async () => {
  const settings = { ...mine, prefs: { ...standard, goodnight: true } }
  const hook = await mount(() => settings, () => ({ ...empty, goodnight: 1000 }), { ...frame, placeholder: true })
  expect(hook.result.current.goodnight).toBeUndefined()
  setFrame(hook.canvas, frame)
  await nextPoll()
  expect(hook.result.current.goodnight).toBe(1000)
  expect(hook.result.current.reserved).toBe(true)
  hook.rerender({ ...hook.options, busy: true })
  expect(hook.result.current.goodnight).toBeUndefined()
  expect(hook.result.current.reserved).toBe(false)
  await nextPoll()
  expect(hook.samples().at(-1).night).toBeUndefined()
  hook.rerender(hook.options)
  expect(hook.result.current.goodnight).toBeUndefined()
})

it('withdraws a pending offer across a fast takeover and a lost reply before accepting the next greeting', async () => {
  const settings = { ...mine, prefs: { ...standard, goodnight: true } }
  let deliver!: (value: unknown) => void
  const answer = vi.fn().mockReturnValue(empty)
    .mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
    .mockRejectedValueOnce(new Error('lost withdrawal'))
  const hook = await mount(() => settings, answer)
  expect(hook.samples()[0].night).toEqual({})
  hook.rerender({ ...hook.options, busy: true, sleepBlocked: true })
  hook.rerender(hook.options)
  await act(async () => { deliver({ ...empty, now: 1200, goodnight: 1200 }) })
  expect(hook.result.current.reserved).toBe(false)
  await nextPoll()
  await nextPoll()
  expect(hook.samples().map(s => s.night)).toEqual([{}, undefined, undefined])
  expect(hook.result.current.goodnight).toBeUndefined()
  answer.mockReturnValueOnce({ ...empty, now: 48000, goodnight: 48000 })
  await nextPoll()
  expect(hook.samples().at(-1).night).toEqual({})
  expect(hook.result.current.goodnight).toBe(48000)
})

it('keeps an idle responder withdrawn while its sleep interactions stay blocked', async () => {
  const settings = { ...mine, prefs: { ...standard, goodnight: true } }
  const hook = await mount(() => settings, () => empty)
  expect(hook.samples()[0].night).toEqual({})
  hook.rerender({ ...hook.options, sleepBlocked: true })
  await nextPoll()
  await nextPoll()
  expect(hook.samples().map(s => s.night)).toEqual([{}, undefined, undefined])
  hook.rerender(hook.options)
  await nextPoll()
  expect(hook.samples().at(-1).night).toEqual({})
})

it('never registers a deep round while social interaction is off, including a mid-sleep opt-in', async () => {
  const settings = { ...mine, social: false, prefs: { ...standard, goodnight: true } }
  const hook = await mount(() => ({ ...settings }), () => empty)
  hook.rerender({ ...hook.options, busy: true, sleepTurn: 7 })
  await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
  expect(hook.samples()).toHaveLength(0)
  await act(async () => { settings.social = true; await events.get('desktop-life-changed')!() })
  expect(hook.samples().at(-1).night).toEqual({ turn: 7, enter: false })
  hook.rerender({ ...hook.options, busy: true, sleepTurn: 8 })
  await nextPoll()
  expect(hook.samples().at(-1).night).toEqual({ turn: 8, enter: true })
})

it('offers only real visible geometry to an authorized quota strip, freezing it until release', async () => {
  const settings = { ...mine, social: false, prefs: { ...standard, gravity: true, pinQuota: true } }
  const hook = await mount(() => settings, () => ({ ...empty, quota: 'seat' }))
  expect(hook.result.current.quota).toBeUndefined()
  const pinned = { ...hook.options, pinSummary: true }
  hook.rerender(pinned)
  await nextPoll()
  expect(hook.samples().at(-1).quotaBody).toBeUndefined()
  setFrame(hook.canvas, { ...frame, mask: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }) })
  await nextPoll()
  expect(hook.samples().at(-1).quotaBody).toEqual([5, 10, 200, 200])
  expect(hook.result.current.quota).toBe('seat')
  expect(hook.result.current.baseline).toBe(1)
  setFrame(hook.canvas, null)
  hook.rerender({ ...pinned, flying: true })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ quotaBody: [5, 10, 200, 200], busy: false })
  // Real takeovers still revoke a flight even when its quota contact was
  // already measured and the strip retains a valid publication.
  hook.rerender({ ...pinned, flying: true, busy: true })
  await nextPoll()
  expect(hook.samples().at(-1)).toMatchObject({ quotaBody: [5, 10, 200, 200], busy: true })
  hook.rerender({ ...pinned, pinSummary: false })
  expect(hook.result.current.quota).toBeUndefined()
  await nextPoll()
  expect(hook.samples().at(-1).quotaBody).toBeUndefined()
})

it('sends a revision-scoped regrab while keeping full retirement for a hidden opening', async () => {
  const settings = { ...mine, prefs: { ...standard, gravity: true, pinQuota: true } }
  const hook = await mount(() => settings, () => empty)
  const regrab = { regrab: { revision: visual.revision } }
  invoke.mockResolvedValueOnce(undefined)
  await hook.result.current.control(regrab)
  expect(invoke).toHaveBeenLastCalledWith('life_control', { action: regrab })
  expect(invoke).not.toHaveBeenCalledWith('life_control', { action: 'stop' })
  invoke.mockResolvedValueOnce(undefined)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  hook.rerender({ ...hook.options, hidden: true })
  expect(invoke).toHaveBeenLastCalledWith('life_control', { action: 'stop' })
})

it('uses existing samples for native peek changes and stops acknowledging them on detach', async () => {
  const settings = { ...mine, social: false, prefs: { ...standard, gravity: true } }
  let wall: {requestId: number; near: boolean | null} | undefined
  const hook = await mount(() => settings, () => ({ ...empty, wall }))
  expect(hook.samples()).toHaveLength(1)
  hook.rerender({ ...hook.options, busy: true, wall: { requestId: 9, near: false } })
  wall = { requestId: 9, near: true }
  await nextPoll()
  expect(hook.samples()[1].wall).toEqual({ requestId: 9, near: false })
  expect(hook.result.current.wall).toEqual(wall)
  hook.rerender({ ...hook.options, busy: true, wall: { requestId: 9, near: true } })
  wall = { requestId: 9, near: null }
  await nextPoll()
  expect(hook.samples()[2].wall).toEqual({ requestId: 9, near: true })
  expect(hook.result.current.wall).toEqual(wall)
  hook.rerender(hook.options)
  wall = undefined
  await nextPoll()
  expect(hook.samples()[3].wall).toBeUndefined()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['my_life', ...Array(4).fill('life_sample')])
})

it.each([
  { mode: 'ready', interval: 32, total: 59 },
  { mode: 'tracking', interval: 85, total: 24 },
  { mode: 'ordinary', interval: 210, total: 10 },
])('keeps the $mode feedback interval on an unchanged painted frame', async ({ mode, interval, total }) => {
  const pixel = new Uint8ClampedArray(128 * 128 * 4).fill(255)
  const mask = vi.fn(() => ({ width: 128, height: 128, data: pixel }))
  const at: number[] = [], delays: number[] = []
  const replies: unknown[] = []
  const start = Date.now()
  const hook = await mount(() => ({ ...mine, prefs: { ...standard, gaze: mode === 'tracking', perch: true } }),
    async () => {
      const sent = Date.now()
      at.push(sent - start)
      await new Promise(resolve => window.setTimeout(resolve, 4))
      delays.push(Date.now() - sent)
      const response = { ...empty, now: Date.now() - start, cue: mode === 'ready' ? waiting : null }
      replies.push(response)
      return response
    }, { ...frame, mask })
  const root = hook.options.root.current!
  Object.defineProperties(root, { clientWidth: { value: 128 }, clientHeight: { value: 128 } })
  vi.spyOn(hook.canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 128, 128))
  const first = readMask(root)
  await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
  expect(readMask(root)).toEqual(first)
  const samples = hook.samples()
  const bytes = (list: unknown[]) => list.reduce<number>((n, value) =>
    n + new TextEncoder().encode(JSON.stringify(value)).byteLength, 0)
  const measurement = { mode, calls: samples.length, bulkReads: mask.mock.calls.length,
    sent: bytes(samples.map(sample => ({ sample }))), received: bytes(replies),
    latency: [Math.min(...delays), Math.max(...delays)] }
  if (process.env.MEASURE_FEEDBACK) process.stdout.write(JSON.stringify(measurement) + '\n')
  expect(at).toEqual(Array.from({ length: total }, (_, i) => i * (interval + 4)))
  expect(measurement.latency).toEqual([4, 4])
  expect(samples.every(s => s.body && !s.busy)).toBe(true)
  if (mode === 'ready') expect(samples[1].receipt).toEqual([9, 0, 'ready'])
  expect(mask).toHaveBeenCalledOnce()
  hook.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
  expect(hook.samples()).toHaveLength(total)
})
