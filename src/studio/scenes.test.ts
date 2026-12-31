import { expect, it, vi } from 'vitest'
import type { Behavior, Line } from './model'
import { resolveBehavior, sceneHistory } from './scenes'

it('merges each rule field independently including false and zero', () => {
  const preset: Behavior = { idleSeconds: 180, events: {
    head: { enabled: true, action: 'thinking', cooldown: 12, lineIds: ['hello'] },
    land: { enabled: false },
  } }
  const local = resolveBehavior({ idleSeconds: 0, events: {
    head: { enabled: false, cooldown: 0 }, land: { action: 'happy' },
  } }, preset, 10)
  expect(local.idleSeconds).toBe(0)
  expect(local.event('head')).toEqual({
    enabled: false, action: 'thinking', cooldown: 0, lineIds: ['hello'],
  })
  expect(local.event('land')).toMatchObject({ enabled: false, action: 'happy' })
  expect(resolveBehavior(undefined, preset).event('head')).toEqual(preset.events!.head)
  expect(resolveBehavior(undefined, preset, 10).idleSeconds).toBe(180)
  expect(resolveBehavior(undefined, undefined, 10).idleSeconds).toBe(10)
  expect(resolveBehavior().idleSeconds).toBe(90)
  for (const value of [0, 10, 3600]) expect(resolveBehavior({ idleSeconds: value }).idleSeconds).toBe(value)
  for (const value of [-1, 9, 10.5, 3601]) expect(resolveBehavior({ idleSeconds: value }).idleSeconds).toBe(90)
})

function line(id: string, extra?: Partial<Line>): Line {
  return { id, text: id, scene: 'head', priority: 2, weight: 1, cooldown: 0, voice: 'silent', ...extra }
}

it('gates the event before drawing one weighted line and chooses only the configured scene and IDs', () => {
  const history = sceneHistory()
  const lines = [line('skip', { priority: 99 }), line('wrong', { scene: 'play', priority: 99 }),
    line('a', { action: 'talking', cooldown: 7 }), line('b', { weight: 3 }), line('low', { priority: 1 })]
  const rule = resolveBehavior({ events: {
    head: { cooldown: 2, action: 'happy', lineIds: ['a', 'b', 'low', 'wrong'] },
  } }).event('head')
  const roll = vi.fn(() => 0.25)
  expect(history.choose(lines, 'head', { ...rule, enabled: false }, 0, roll)).toBeUndefined()
  expect(history.choose(lines, 'head', rule, 0, roll)?.message).toBe('b')
  expect(history.choose(lines, 'head', rule, 1999, roll)).toBeUndefined()
  expect(roll).toHaveBeenCalledOnce()
  expect(history.choose(lines, 'head', rule, 2000, roll)).toMatchObject({ message: 'a', action: 'happy' })
  expect(history.choose(lines, 'head', rule, 4000, roll)?.message).toBe('b')
  // Sentence cooldown still applies even though the event itself is ready.
  expect(history.choose(lines, 'head', rule, 6000, roll)?.message).toBe('b')
  expect(history.choose(lines, 'head', { ...rule, action: undefined }, 9000, roll))
    .toMatchObject({ message: 'a', action: 'talking' })
  expect(roll).toHaveBeenCalledTimes(5)
})

it('uses the scene default for a plain line and permits an explicit action with no book', () => {
  const rule = resolveBehavior().event('head')
  const history = sceneHistory()
  expect(history.choose([], 'head', rule)).toBeUndefined()
  expect(history.choose([line('only')], 'head', rule)).toMatchObject({ message: 'only', action: 'touched' })
  const play = { ...rule, cooldown: 3600, action: 'playing' }
  expect(history.choose([], 'play', play, 0)).toEqual({ line: undefined, message: '', action: 'playing' })
  expect(history.ready('play', play, 3599999)).toBe(false)
  expect(history.ready('play', play, 3600000)).toBe(true)
  expect(sceneHistory().ready('play', play, 10)).toBe(true)
})

it('ranks exact touch conditions ahead of general lines while preserving weights and cooldowns', () => {
  const base = line('legacy', { priority: 100 })
  const ear = line('ear', { hotspot: 'ear' })
  const lifted = line('lift', { stage: 'lift', scene: 'play' })
  const pair = line('pair', { stage: 'head', hotspot: 'ear', cooldown: 3, priority: 0 })
  const lines = [base, ear, pair, lifted]
  const history = sceneHistory()
  const rule = resolveBehavior().event('head')
  const stage = 'head' as const
  expect(history.choose(lines, 'head', rule, 0)?.line).toBe(base)
  expect(history.choose(lines, 'head', rule, 1, Math.random, { stage, hotspot: 'tail' })?.line).toBe(base)
  expect(history.choose(lines, 'head', rule, 2, Math.random, { stage, hotspot: 'ear' })?.line).toBe(pair)
  expect(history.choose(lines, 'head', rule, 3, Math.random, { stage, hotspot: 'ear' })?.line).toBe(ear)
  expect(history.choose(lines, 'head', rule, 3002, Math.random, { stage, hotspot: 'ear' })?.line).toBe(pair)
  expect(history.choose(lines, 'play', rule, 3003)?.line).toBeUndefined()
  expect(history.choose(lines, 'play', rule, 3004, Math.random, { stage: 'lift', specific: true })?.line).toBe(lifted)
  expect(history.choose(lines, 'head', rule, 3005, Math.random, { stage: 'soothed', specific: true })).toBeUndefined()
})
