import type { RuleOverride } from '../appearance/catalog'
import type { ActionId, ActionRule } from '../appearance/actionProtocol'
import type { Scene } from '../studio/model'

export type EventName = `pet.${Scene | 'arrive' | 'interaction'}` | 'attention.near' | 'attention.drag' | 'attention.typing'
  | 'work.phase' | 'social.encounter'
export type EventSource = 'house' | 'window' | 'clock' | 'attention' | 'work' | 'social'
export type EventPhase = 'instant' | 'start' | 'renew' | 'end'

export interface Opportunity {
  eventId: string
  source: EventSource
  name: EventName
  petId: string
  member: number
  at: number
  expires: number
  phase: EventPhase
}
export interface Context {
  busy?: boolean
  quiet?: boolean
  elapsedMs?: number
  distance?: 'near' | 'far'
  familiar?: boolean
  alone?: boolean
  upstreamAccepted?: boolean
  chance?: number
  silentWeight?: number
}
const ownership: Record<EventSource, readonly EventName[]> = {
  house: ['pet.summon', 'pet.head', 'pet.play', 'pet.land', 'pet.idle', 'pet.arrive'],
  window: ['pet.head', 'pet.play', 'pet.land', 'pet.interaction'], clock: ['pet.idle'],
  attention: ['attention.near', 'attention.drag', 'attention.typing'],
  work: ['work.phase'], social: ['social.encounter'],
}

export function opportunity(source: EventSource, name: EventName, petId: string, member: number,
  eventId: string, at: number, expires = at + 3000, phase: EventPhase = 'instant'): Opportunity {
  // An allowlist, even when the caller holds a much richer native report.
  return { source, name, petId, member, eventId, at, expires, phase }
}

// One inbox per independent owner. Member/role changes cannot create a second
// chance. Continued signals extend a lease without re-drawing an action.
export function inbox(petId: string) {
  const seen = new Map<string, number>()
  const active = new Map<string, Opportunity>()
  function expire(now: number) {
    const ended: Opportunity[] = []
    for (const [key, e] of active) if (now >= e.expires) {
      active.delete(key)
      ended.push(e)
    }
    for (const [key, deadline] of seen) if (now >= deadline) seen.delete(key)
    return ended
  }
  function receive(e: Opportunity, now: number, permitted: boolean) {
    if (!permitted || !Object.hasOwn(ownership, e.source) || !ownership[e.source].includes(e.name)) return false
    expire(now)
    if (e.petId !== petId || !Number.isSafeInteger(e.member) || e.member < 0 || e.member >= 64 ||
      typeof e.eventId !== 'string' || !e.eventId || e.eventId.length > 80 ||
      !Number.isSafeInteger(e.at) || !Number.isSafeInteger(e.expires) || e.at > now || e.expires <= now ||
      e.expires - e.at > (e.phase === 'instant' ? 3000 : 60_000)) return false
    const key = e.source + '/' + e.eventId
    if (e.phase === 'renew' || e.phase === 'end') {
      const previous = active.get(key)
      if (!previous || previous.member !== e.member || previous.name !== e.name || previous.at > e.at) return false
      if (e.phase === 'end') active.delete(key)
      else if (e.expires > previous.expires) active.set(key, e)
      seen.set(key, now + 60_000)
      return false
    }
    if ((e.phase !== 'instant' && e.phase !== 'start') || seen.has(key) || seen.size >= 1024) return false
    seen.set(key, now + 60_000)
    if (e.phase === 'start') active.set(key, e)
    return true
  }
  return { receive, expire, live: () => [...active.values()], stop: () => active.clear() }
}

export interface Target {
  sourceId: string
  actionId: ActionId
  substitute?: boolean
}
export type RuleCandidate = RuleOverride & { condition?: ActionRule['condition'] }

function eligible(rule: RuleCandidate, e: Opportunity, c: Context) {
  if (!rule.enabled || rule.petId !== e.petId || rule.event !== e.name ||
    !Number.isInteger(rule.weight) || rule.weight < 1 || rule.weight > 1000 ||
    (c.elapsedMs ?? 0) < rule.afterMs) return false
  switch (rule.condition) {
    case undefined: case 'always': return true
    case 'alone': return !!c.alone
    case 'near': return c.distance === 'near'
    case 'familiar': return !!c.familiar
    default: return false
  }
}
function compare(a: RuleCandidate, b: RuleCandidate) {
  return b.priority - a.priority || a.order - b.order ||
    (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0) ||
    (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)
}
export function weighted<T extends { weight: number }>(pool: readonly T[], random: () => number, silent = 0) {
  if (!pool.length) return
  let ticket = random() * pool.reduce((sum, r) => sum + r.weight, Math.max(0, silent))
  for (const item of pool) {
    ticket -= item.weight
    if (ticket < 0) return item
  }
}

// The owner resolves support first and calls decide once. A ticket is only
// committed by the presenter after the last visibility and ownership check.
export function ruleHistory() {
  const until = new Map<string, number>()
  const identity = (r: RuleCandidate) => r.petId + '/' + r.sourceId + '/' + r.ruleId
  function candidates(rules: readonly RuleCandidate[], event: Opportunity, c: Context, now: number) {
    if (c.busy || c.quiet || now < event.at || now >= event.expires) return []
    return rules.filter(r => eligible(r, event, c) && (until.get(identity(r)) ?? 0) <= now).sort(compare)
  }
  function decide<T extends Target>(rules: readonly RuleCandidate[], event: Opportunity, c: Context,
    now: number, resolve: (rule: RuleCandidate) => T | undefined, random: () => number) {
    const tier = new Map<string, { weight: number; rule: RuleCandidate; target: T }>()
    let priority: number | undefined
    for (const rule of candidates(rules, event, c, now)) {
      if (priority !== undefined && rule.priority < priority) break
      const target = resolve(rule)
      if (!target || (target.substitute && !rule.allowFallback)) continue
      priority = rule.priority
      const key = target.sourceId + '/' + target.actionId
      if (!tier.has(key)) tier.set(key, { weight: rule.weight, rule, target })
    }
    const chance = c.chance ?? 1
    if (!tier.size || (!c.upstreamAccepted && (!(chance > 0) || (chance < 1 && random() >= chance)))) return
    const winner = weighted([...tier.values()], random, c.silentWeight)
    if (!winner) return
    const { rule, target } = winner
    let done = false
    function commit(at: number) {
      if (done || at < now || at >= event.expires || (until.get(identity(rule)) ?? 0) > at) return false
      done = true
      until.set(identity(rule), at + rule.cooldownMs)
      return true
    }
    return { rule, target, commit }
  }
  return { candidates, decide }
}
