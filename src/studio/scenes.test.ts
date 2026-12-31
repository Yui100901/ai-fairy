import { expect, it } from 'vitest'
import type { Behavior } from './model'
import { resolveBehavior } from './scenes'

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
