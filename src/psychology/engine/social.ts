import { traitKeys, type SocialRule, type Traits } from '../config'
import { matches } from './fields'
import { clamp } from './model'
import type { EventKind } from './options'

export interface PublicCue {
  rootId: string
  kind: EventKind
  at: number
  actor: string
  guest: string
  intensity: number
  confirmed: boolean
  hops: number
}
export interface ObserverHost {
  now: number
  helper: string
  helperTraits: Traits
  guestTraits: Traits
  trustToHelper?: number
  sameScreen: boolean
  near: boolean
  visible: boolean
  permitted: boolean
  eligible: boolean
  programReady: boolean
  seen?: readonly string[]
  lastAt?: number
  distanceFactor?: number
  relationshipFactor?: number
  expires?: number
  minIntensity?: number
}
export interface Observation {
  reason: string
  intensity: number
  program?: string
  expires?: number
}

// The host supplies already reserved roles and permission checks. This
// function can return a candidate, never a reservation or a result event.
export function observeCue(rule: SocialRule, cue: PublicCue, host: ObserverHost): Observation {
  const reject = (reason: string) => ({reason, intensity: 0})
  if (rule.on !== cue.kind || !cue.confirmed || !cue.rootId) return reject('unconfirmed')
  if (cue.hops !== 0 || host.seen?.includes(cue.rootId)) return reject('echo')
  if (![cue.actor, cue.guest, host.helper].every(Boolean) ||
      new Set([cue.actor, cue.guest, host.helper]).size !== 3) return reject('role')
  if (!host.visible || !host.near || !host.sameScreen) return reject('out-of-view')
  if (!host.permitted || !host.eligible) return reject('forbidden')
  const expires = Math.min(cue.at + rule.limits.ttlMs, host.expires ?? Infinity)
  if (!Number.isSafeInteger(host.now) || !Number.isSafeInteger(cue.at) || host.now < cue.at ||
      host.now >= expires || !Number.isSafeInteger(expires)) return reject('expired')
  if (host.lastAt !== undefined && host.now - host.lastAt < rule.limits.cooldownMs) return reject('cooldown')
  const intensity = clamp(cue.intensity * clamp(host.distanceFactor ?? 1, 0, 1) *
    clamp(host.relationshipFactor ?? 1, 0, 1) * (.5 + host.helperTraits.sensitivity / 100))
  if (!Number.isFinite(intensity) || intensity <= 0 || intensity < (host.minIntensity ?? 1)) return reject('intensity')
  function read(traits: Traits, trust?: number) {
    return (field: string) => {
      if (field === 'cue.intensity') return intensity
      if (field === 'self.relationship.toHelper.trust') return trust
      const key = traitKeys.find(t => field === 'self.traits.' + t)
      return key ? traits[key] : undefined
    }
  }
  if (!matches(rule.offer, read(host.helperTraits))) return reject('not-offered')
  if (!matches(rule.accept, read(host.guestTraits, host.trustToHelper))) return reject('refused')
  if (!host.programReady) return reject('unavailable')
  return {reason: 'eligible', intensity, expires, program: rule.program}
}
