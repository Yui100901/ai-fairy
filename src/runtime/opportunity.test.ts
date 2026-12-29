import { expect, it, vi } from 'vitest'
import { inbox, opportunity, ruleHistory, type RuleCandidate } from './opportunity'

const e = opportunity('clock', 'pet.idle', 'pet-a', 0, 'idle-1', 100)
function rule(id: string, weight = 1, extra: Partial<RuleCandidate> = {}): RuleCandidate {
  return { petId: 'pet-a', appearanceId: 'codex', sourceId: 'picnic', event: e.name,
    ruleId: `rules:${id}`, actionId: `picnic:${id}`, enabled: true, priority: 10, weight,
    cooldownMs: 500, afterMs: 0, order: 0, allowFallback: false, ...extra }
}
const rules = [rule('a', 3), rule('b', 2), rule('c'), rule('low', 1000, { priority: -1 })]
const same = (r: RuleCandidate) => r

it('checks freshness, source and member before advancing the shared opportunity', () => {
  const input = inbox('pet-a')
  expect(input.receive(e, 101, false)).toBe(false)
  expect(input.receive({ ...e, source: 'work' }, 101, true)).toBe(false)
  expect(input.receive({ ...e, member: -1 }, 101, true)).toBe(false)
  expect(input.receive(e, 99, true)).toBe(false)
  expect(input.receive(e, e.expires, true)).toBe(false)
  expect(input.receive(e, 101, true)).toBe(true)
  expect(input.receive({ ...e, member: 1 }, 101, true)).toBe(false)
  expect(input.receive({ ...e, petId: 'pet-b' }, 101, true)).toBe(false)
  expect(inbox('pet-b').receive({ ...e, petId: 'pet-b' }, 102, true)).toBe(true)
})

it('renews or ends an authorized lease without a second chance and expires by the owner clock', () => {
  const input = inbox('pet-a')
  const signal = opportunity('work', 'work.phase', 'pet-a', 1, 'work-1', 500, 1000, 'start')
  expect(input.receive(signal, 500, true)).toBe(true)
  expect(input.receive({ ...signal, phase: 'renew', at: 600, expires: 1300 }, 600, true)).toBe(false)
  expect(input.expire(1100)).toEqual([])
  expect(input.receive({ ...signal, phase: 'end', member: 0, at: 1100, expires: 1200 }, 1100, true)).toBe(false)
  expect(input.live()).toHaveLength(1)
  expect(input.expire(1300)).toHaveLength(1)
  expect(input.live()).toEqual([])
  const second = { ...signal, eventId: 'work-2', at: 2000, expires: 2300 }
  expect(input.receive(second, 2000, true)).toBe(true)
  expect(input.receive({ ...second, phase: 'end' }, 2100, true)).toBe(false)
  expect(input.live()).toEqual([])
})

it('uses stable rule order, deduplicates the final target and preserves exact 3/2/1 boundaries', () => {
  const h = ruleHistory()
  const duplicate = rule('duplicate', 999, { actionId: 'picnic:a', order: 1 })
  const choose = (roll: number) => h.decide([duplicate, ...rules].reverse(), e, {}, 100, same, () => roll)
  expect([0, 0.4999, 0.5, 0.8333, 5 / 6, 0.99].map(n => choose(n)?.rule.ruleId))
    .toEqual(['rules:a', 'rules:a', 'rules:b', 'rules:b', 'rules:c', 'rules:c'])
  const authorized = rule('d', 500, { allowFallback: true, order: 2 })
  const candidate = h.decide([...rules, authorized], e, {}, 100, r =>
    r === authorized ? { ...r, substitute: true, actionId: 'picnic:a' } : r, () => .6)
  expect(candidate?.rule.ruleId).toBe('rules:b')
})

it('gates permissions and conditions before a single chance and commits cooldown only on presentation', () => {
  const h = ruleHistory()
  const tea = rule('tea', 1, { afterMs: 90000, cooldownMs: 90000, condition: 'near' })
  const play = () => h.decide([tea], e, { distance: 'near', elapsedMs: 90000, upstreamAccepted: true, chance: .01 },
    120, same, roll)
  const roll = vi.fn(() => .5)
  for (const input of [{ busy: true }, { quiet: true }, { elapsedMs: 89000 }, { distance: 'far' as const }]) {
    expect(h.decide([tea], e, { elapsedMs: 90000, distance: 'near', ...input }, 120, same, roll)).toBeUndefined()
  }
  expect(roll).not.toHaveBeenCalled()
  expect(play()).toBeDefined()
  expect(roll).toHaveBeenCalledOnce()
  const active = play()!
  expect(active.commit(130)).toBe(true)
  expect(active.commit(140)).toBe(false)
  expect(play()).toBeUndefined()
  expect(h.candidates([tea], { ...e, at: 90130, expires: 90300 }, { distance: 'near', elapsedMs: 90000 }, 90130)).toEqual([tea])
})

it('skips an unauthorized fallback, tries the next tier and allows no response', () => {
  const history = ruleHistory()
  const blocked = rule('high', 1, { priority: 11 })
  const resolve = (r: RuleCandidate) => ({ ...r, substitute: r === blocked })
  expect(history.decide([blocked, ...rules], e, {}, 100, resolve, () => 0)?.rule.ruleId).toBe('rules:a')
  expect(history.decide([blocked], e, {}, 100, resolve, () => 0)).toBeUndefined()
  expect(history.decide(rules, e, { chance: 0 }, 100, same, () => 0)).toBeUndefined()
  expect(history.decide(rules, e, { silentWeight: 1 }, 100, same, () => .95)).toBeUndefined()
  expect(history.decide(rules, e, {}, 100, same, () => 0)?.commit(e.expires)).toBe(false)
})
