import type { Profile } from '../profiles/model'
import { validCondition } from '../studio/model'
import { localDeadline } from './localDeadline'
import { opportunity } from './opportunity'
import type { PartGesture } from '../appearance/partBindings'

const gestures: Record<PartGesture, true> = {
  tap:true, double:true, hold:true, stroke:true, tickle:true, repeat:true, grip:true, release:true, prop:true,
}

function readPart({partId,gesture}:Record<string, unknown>) {
  if (partId === undefined && gesture === undefined) return {}
  if (typeof partId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(partId) ||
      typeof gesture !== 'string' || !Object.hasOwn(gestures, gesture)) return
  return { partId, gesture: gesture as PartGesture }
}

// The channel, not the sender, binds the owner and its current revision.
// Only the two wire shapes produced by useWindowLines get local clock slack.
// Keep raw timestamps intact and never renew a deadline after an async read.
export function windowTouch(owner: Pick<Profile, 'id' | 'revision' | 'group'>, data: Record<string, unknown>, now: number) {
  const { type, scene, member, eventId, stage, hotspot, round, at, expires } = data
  const head = type === 'gesture' && scene === 'head' && stage === 'head'
  const body = type === 'interaction' && stage === 'body' && scene === undefined &&
    typeof round === 'number' && Number.isSafeInteger(round) && round >= 0
  const name = head ? 'pet.head' : 'pet.interaction'
  const part = readPart(data)
  if (!part) return 'invalid'
  if ((!head && !body) || (data.source !== undefined && data.source !== 'window') ||
      (data.phase !== undefined && data.phase !== 'instant') || (data.name !== undefined && data.name !== name) ||
      (data.petId !== undefined && data.petId !== owner.id) ||
      (data.revision !== undefined && data.revision !== owner.revision) ||
      typeof member !== 'number' || !Number.isSafeInteger(member) || member < 0 || member >= 64 ||
      member > (owner.group?.copies.length ?? 0) || typeof eventId !== 'string' || !eventId || eventId.length > 80 ||
      (hotspot !== undefined && typeof hotspot !== 'string') ||
      !validCondition(head ? 'head' : 'play', { stage, hotspot })) return 'invalid'
  const limit = head ? 3000 : 1200
  const time = localDeadline(at, expires, now, limit)
  if (!time) {
    if (typeof at === 'number' && Number.isSafeInteger(at) && typeof expires === 'number' &&
        Number.isSafeInteger(expires) && expires > at && expires - at <= limit) {
      return expires <= now ? 'expired' : 'future'
    }
    return 'invalid'
  }
  return {
    event: opportunity('window', name, owner.id, member, eventId, time.start, time.until),
    scene: head ? 'head' as const : 'play' as const,
    signal: { stage, hotspot, ...part, ...(body && { round, specific: true }) } as const,
  }
}
