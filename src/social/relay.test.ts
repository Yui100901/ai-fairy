import { expect, it } from 'vitest'
import { sample } from '../play/score'
import { perform, type Cue } from './scene'
import { relayFrame, relayScore, type Relay, type Response } from './relay'

it.each(['catch', 'return', 'rescue', 'dodge', 'startle'] as Response[])('uses the same %s phases in both roles of an isolated rehearsal', response => {
  const score = relayScore(response)
  const relay = { response, meet: 1100, release: 1700, duration: score.duration }
  for (const ms of [0, 450, 1000, 1100, 1699, 1700, 2500]) {
    const frame = sample(score, ms)
    for (const role of [0, 1] as const) {
      expect(frame.roles[role]).toMatchObject(relayFrame(relay, role, ms)!)
    }
  }
  expect(score.steps.every(step => step.kind === 'body' || step.kind === 'dialogue')).toBe(true)
  expect(score.plans).toBeUndefined()
})

it('seeks by the actual meeting marker, suppresses invalid/reduced cues and shows one return', () => {
  const relay: Relay = { response: 'return', meet: 260, release: 520, duration: 900 }
  const cue: Cue = { role: 1, interaction: 32, segment: 0, action: 'paper', start: 100, duration: 900, relay }
  expect(perform(cue, 250, false)?.message).toBe('我来接！')
  expect(perform(cue, 360, false)?.message).toBe('接稳啦！')
  expect(perform(cue, 620, false)?.message).toBe('再来一次！')
  expect(perform(cue, 1000, false)).toBeUndefined()
  expect(perform(cue, 450, true)).toBeUndefined()
  expect(perform({ ...cue, duration: 1000 }, 450, false)).toBeUndefined()
  expect(perform({ ...cue, start: null }, 450, false)).toBeUndefined()
})
