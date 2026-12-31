import { useEffect, useState } from 'react'
import { listRules, onCatalogChanged, queryCatalog, type CatalogItem } from '../appearance/catalog'
import type { Profile } from '../profiles/model'
import type { Scene } from '../studio/model'
import type { SceneEnvironment } from './environment'
import { ruleHistory, type Context, type Opportunity, type RuleCandidate } from './opportunity'
import { permitted, prepareSingle, reference, resolveSingle, type SingleSequence } from './single'

export interface RuntimeRules {
  revision: number
  candidates: RuleCandidate[]
  resolve: (rule: RuleCandidate) => Promise<SingleSequence | undefined>
}
type Books = Map<string, RuntimeRules>
type Clock = Pick<SceneEnvironment, 'now' | 'random'>

export function forScene(set: RuntimeRules | undefined, scene: Scene) {
  return set?.candidates.filter(rule => rule.enabled && rule.event === 'pet.' + scene) ?? []
}

export function idleInterval(seconds: number, hasLegacy: boolean, rules?: RuntimeRules) {
  if (!seconds) return 0
  const intervals = forScene(rules, 'idle').map(rule => rule.afterMs || seconds * 1000)
  return intervals.length ? Math.min(...intervals) : hasLegacy ? seconds * 1000 : 0
}

// Resolve distinct actions in the best ready tier only. Continue lower if
// none can run. An interrupted read does not consume a ticket or cooldown.
export async function selectRule(set: RuntimeRules, history: ReturnType<typeof ruleHistory>,
  event: Opportunity, context: Context, clock: Clock, current: () => boolean) {
  const pool = history.candidates(set.candidates, event, context, clock.now())
  while (pool.length && current()) {
    const lower = pool.findIndex(r => r.priority < pool[0]!.priority)
    const tier = pool.splice(0, lower < 0 ? pool.length : lower)
    const requests = new Map<string, Promise<SingleSequence | undefined>>()
    const plans = new Map<RuleCandidate, SingleSequence>()
    await Promise.all(tier.map(async rule => {
      const key = reference(rule) + '/' + rule.allowFallback
      const promise = requests.get(key) ?? set.resolve(rule).catch(() => undefined)
      requests.set(key, promise)
      const result = await promise
      if (result && (!result.substitute || rule.allowFallback)) plans.set(rule, result)
    }))
    if (!current()) return
    if (plans.size) return history.decide(tier, event, context, clock.now(), r => plans.get(r), clock.random)
  }
}

export async function readRuntimeRules(pets: readonly Profile[], read = listRules): Promise<Books> {
  const rows = await Promise.all(pets.filter(p => p.enabled).map(async pet => {
    const rules = await read(pet.id).catch(() => [])
    const candidates = rules.filter(r => r.enabled && r.petId === pet.id && r.appearanceId === (pet.packId ?? pet.appearance))
    return { pet, candidates }
  }))
  const active = rows.filter(row => row.candidates.length)
  if (!active.length) return new Map()
  const snapshot = await queryCatalog({ slots: 1, entry: 'rule' })
  const items = new Map<string, CatalogItem>()
  for (const item of snapshot.items) if (permitted(item, 'rule')) items.set(reference(item), item)
  const result: Books = new Map()
  for (const { pet, candidates } of active) {
    result.set(pet.id, {
      revision: snapshot.revision, candidates,
      async resolve(rule) {
        const item = items.get(reference(rule))
        return item && prepareSingle(item, pet, 'rule', rule.allowFallback,
          (owner, source, id) => resolveSingle(owner, source, id, snapshot.revision))
      },
    })
  }
  return result
}

// Keep the instance list and library snapshot outside the rendering loop.
// A stale asynchronous load must not resurrect the previous costume.
export function usePublishedRules(pets: readonly Profile[], read?: typeof listRules) {
  const key = read ? JSON.stringify(pets.filter(p => p.enabled)
    .map(p => [p.id, p.revision, p.appearance, p.packId, p.generation])) : ''
  const [saved, set] = useState<{ key: string; books: Books }>()
  useEffect(() => {
    if (!key || !read) return
    let live = true, serial = 0
    let dispose: (() => void) | undefined
    async function load() {
      const request = ++serial
      const books = await readRuntimeRules(pets, read).catch(() => new Map())
      if (live && request === serial) set({ key, books })
    }
    void load()
    void onCatalogChanged(() => {
      if (!live) return
      set(undefined)
      void load()
    }).then(off => { if (live) dispose = off; else off() }).catch(() => {})
    return () => { live = false; dispose?.() }
  }, [key, read])
  return { loading: !!key && saved?.key !== key, books: key && saved?.key === key ? saved.books : undefined }
}
