import { expect, it } from 'vitest'
import { actionNames } from '../appearance/actions'
import { perform, type Cue } from './scene'

const durations: Record<Cue['action'], number> = {
  snack: 4200, greet: 1600, welcome: 1600, watch: 800, mimic: 2200, rest: 2800, snuggle: 2000, paper: 2400,
  threat: 2000, retreat: 2000, counter: 2000, tease: 2000, chase: 3000, fly: 4000, carry: 7000,
}

function cue(action: Cue['action'], role: Cue['role']): Cue {
  return { action, duration: durations[action], role, interaction: 1, segment: 0, start: 1000 }
}

it('only plays within a confirmed segment and seeks the beat for this role', () => {
  const first = cue('mimic', 0)
  const second = cue('mimic', 1)
  expect(perform({ ...first, start: null }, 1500, false)).toBeUndefined()
  expect(perform(first, 999, false)).toBeUndefined()
  expect(perform(first, 1450, false)?.action).toBe('playing')
  expect(perform(second, 1450, false)?.action).toBe('listening')
  expect(perform(first, 2300, false)?.action).toBe('listening')
  expect(perform(second, 2300, false)?.action).toBe('playing')
  expect(perform(second, 3200, false)).toBeUndefined()
})

it('does not present a mismatched build, invalid slot or expired host clock', () => {
  const sender = cue('paper', 0)
  expect(perform({ ...sender, duration: sender.duration + 1 }, 1100, false)).toBeUndefined()
  expect(perform({ ...sender, role: 2 } as unknown as Cue, 1100, true)).toBeUndefined()
  expect(perform(sender, NaN, false)).toBeUndefined()
  expect(perform(sender, Infinity, true)).toBeUndefined()
})

it('lets the original head tap finish and assigns relay beats to the new pair', () => {
  expect(perform(cue('watch', 0), 1050, false)).toEqual({ action: 'idle', message: '' })
  expect(perform(cue('watch', 1), 1050, false)?.action).toBe('listening')
  const sender = cue('paper', 0)
  expect(perform(sender, 1100, false)?.message).toBe('接住！')
  expect(perform({ ...sender, segment: 1 }, 1100, false)?.message).toBe('接着传！')
  expect(perform(cue('paper', 1), 2800, false)?.action).toBe('done')
})

it('retains the calibrated idle pose through alignment, flight and landing', () => {
  for (const role of [0, 1] as const) {
    for (const elapsed of [1400, 2300, 3700, 5100, 5550]) {
      expect(perform(cue('carry', role), 1000 + elapsed, false)).toEqual({ action: 'idle', message: '' })
    }
  }
})

it('uses supported local actions and a brief quiet response with reduced motion', () => {
  for (const action of Object.keys(durations) as Cue['action'][]) {
    for (const role of [0, 1] as const) {
      const c = cue(action, role)
      for (let t = 0; t < c.duration; t += 200) {
        const normal = perform(c, 1000 + t, false)!
        expect(Object.hasOwn(actionNames, normal.action)).toBe(true)
        const quiet = perform(c, 1000 + t, true)!
        expect(['idle', 'listening']).toContain(quiet.action)
        expect(quiet.message).toBe('')
        if (t >= 800) expect(quiet.action).toBe('idle')
      }
    }
  }
})

it('keeps both snack endings aligned without a second client-side draw', () => {
  const a = cue('snack', 0), b = cue('snack', 1)
  expect(perform(a, 1300, false)?.duet).toBe('duet-snack')
  expect(perform({ ...a, spotted: true }, 3000, false)?.message).toContain('望风')
  expect(perform(a, 3700, false)?.message).toBe('分你一半！')
  expect(perform(b, 3700, false)?.message).toBe('好脆！')
  expect(perform({ ...a, spotted: true }, 3700, false)?.message).toBe('我什么都没拿！')
  expect(perform({ ...b, spotted: true }, 3700, false)?.duet).toBe('duet-startle')
  expect(perform(b, 5200, false)).toBeUndefined()
})
