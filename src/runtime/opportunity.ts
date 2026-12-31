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
  function receive(e: Opportunity, now: number, permitted: boolean, reject?: (why: 'duplicate' | 'capacity') => void) {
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
    if (e.phase !== 'instant' && e.phase !== 'start') return false
    if (seen.has(key) || seen.size >= 1024) {
      reject?.(seen.has(key) ? 'duplicate' : 'capacity')
      return false
    }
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
