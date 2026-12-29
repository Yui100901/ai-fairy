import { expect, it, vi } from 'vitest'
import { listRules, queryCatalog, type CatalogItem } from '../appearance/catalog'
import { defaults } from '../profiles/model'
import { opportunity, ruleHistory, type RuleCandidate } from './opportunity'
import { readRuntimeRules, selectRule } from './rules'
import type { SingleSequence } from './single'

vi.mock('../appearance/catalog', () => ({ listRules: vi.fn(), queryCatalog: vi.fn() }))

const pet = defaults().pets[0]!
const rule: RuleCandidate = {
  petId: pet.id, appearanceId: pet.appearance, sourceId: 'tea', actionId: 'tea:pause',
  ruleId: 'tea:break', event: 'pet.head', priority: 8, weight: 1, cooldownMs: 200,
  allowFallback: false, order: 1, afterMs: 0, enabled: true,
}
const plan: SingleSequence = {
  sourceId: 'tea', actionId: 'tea:pause', substitute: false, duration: 1000,
  beats: [{ at: 0, action: 'core:happy' }],
}
const event = opportunity('house', 'pet.head', pet.id, 0, 'e1', 100)

it('loads one shared rule snapshot and rejects disabled, foreign and mismatched entries', async () => {
  const item: CatalogItem = {
    sourceId: 'tea', sourceKind: 'library', version: 2, actionId: 'tea:pause', name: '喝茶',
    entries: ['rule'], tags: [], kind: 'composite', slots: 1, broadcast: false,
    composite: { id: 'tea:pause', name: '喝茶', entries: ['rule'], slots: 1, tags: [], segments: [{
      id: 'cup', startMs: 0, durationMs: 1000, steps: [
        { id: 'a', atMs: 0, durationMs: 1000, kind: 'body', slot: 0, action: 'core:happy' },
      ],
    }] },
  }
  vi.mocked(listRules).mockResolvedValue([rule, { ...rule, enabled: false }, { ...rule, appearanceId: 'old' }])
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 3, items: [item] })
  const books = await readRuntimeRules([...defaults().pets, { ...pet, enabled: false }])
  expect(books.size).toBe(1)
  expect(queryCatalog).toHaveBeenCalledExactlyOnceWith({ slots: 1, entry: 'rule' })
  expect(books.get(pet.id)?.candidates).toEqual([rule])
  expect(await books.get(pet.id)?.resolve(rule)).toEqual(plan)
  expect(await books.get(pet.id)?.resolve({ ...rule, sourceId: 'other' })).toBeUndefined()
})

it('checks each target once per tier, allows a lower tier after failure and draws only once', async () => {
  const clock = { now: () => 101, random: vi.fn(() => 0) }
  const high = { ...rule, actionId: 'tea:missing' as const, priority: 10 }
  const resolve = vi.fn(async (item: RuleCandidate) => {
    if (item.actionId === 'tea:missing') throw Error('gone')
    return plan
  })
  const set = { revision: 3, resolve, candidates: [high, { ...high, ruleId: 'tea:repeat' as const }, rule,
    { ...rule, priority: 2, actionId: 'tea:other' as const }] }
  const chosen = await selectRule(set, ruleHistory(), event, {}, clock, () => true)
  expect(chosen?.rule).toBe(rule)
  expect(resolve).toHaveBeenCalledTimes(2)
  expect(clock.random).toHaveBeenCalledOnce()
})

it('does not authorise a substitution or draw after the owner cancels', async () => {
  const clock = { now: () => 101, random: vi.fn(() => 0) }
  const set = { revision: 3, candidates: [rule], resolve: async () => ({ ...plan, substitute: true }) }
  expect(await selectRule(set, ruleHistory(), event, {}, clock, () => true)).toBeUndefined()
  let active = true
  const cancelled = { ...set, resolve: async () => { active = false; return plan } }
  expect(await selectRule(cancelled, ruleHistory(), event, {}, clock, () => active)).toBeUndefined()
  expect(clock.random).not.toHaveBeenCalled()
})
