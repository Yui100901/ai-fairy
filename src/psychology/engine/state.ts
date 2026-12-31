import { emotionKeys, traitKeys, type Emotions, type PsychologyModule, type Traits } from '../config'
import type { Opportunity } from '../../runtime/opportunity'
import { activeFeelings, appraise, relax } from './feelings'
import { currentTime, type MindContext, type MindEvent, type MindState, type Role, type Trace } from './model'
import { advanceNeeds, type Activity } from './needs'
import { eventKinds, type EventKind } from './options'

export function initialState(config: PsychologyModule, owner: string, now = 0, revision = config.revision): MindState {
  const traits = Object.fromEntries(traitKeys.map(key => [key, config.traits?.[key] ?? 50])) as Traits
  const emotion = Object.fromEntries(emotionKeys.map(key => [key, config.response?.[key]?.baseline ?? 0])) as Emotions
  const state: MindState = {
    owner, revision, version: 0, sequence: 0, at: now, traits, emotion, active: [],
    mood: {valence: 0, arousal: 20}, needs: {}, urgent: [], needUsage: [],
    origins: [], recent: [], seen: [], history: [], paused: false,
  }
  state.active = activeFeelings(config, state)
  return {...state, ...advanceNeeds(state, config, 0, 'awake')}
}

export function project(state: MindState, config: PsychologyModule, now: number, activity: Activity = 'awake'): MindState {
  const at = currentTime(state, now)
  if (at === state.at) return state
  const elapsed = at - state.at
  return {
    ...state, at, ...relax(state, config, elapsed), ...advanceNeeds(state, config, elapsed, activity),
    seen: state.seen.filter(e => e.until > at),
    recent: state.recent.filter(e => e.expires > at),
    history: state.history.filter(e => Math.max(e.until, e.expires) > at),
  }
}

// Pausing is a real mutation. During suspension emotional offsets can fade
// but neither unmet needs nor playback rewards accumulate.
export function setPaused(state: MindState, config: PsychologyModule, now: number, paused: boolean) {
  if (paused === state.paused) return state
  const next = project(state, config, now)
  return {
    ...next, paused, version: next.version + 1,
    seen: next.seen.map(row => ({...row, lease: undefined})),
    history: next.history.map(row => row.status === 'playing' ? {...row, status: 'cancelled' as const} : row),
  }
}

export function fromOpportunity(event: Opportunity): MindEvent {
  const {petId, name, source, eventId, phase, at, expires, member} = event
  return {owner: petId, kind: name, source, eventId, phase, at, expires, member}
}

export function sourceFor(kind: EventKind): Opportunity['source'] {
  if (kind === 'pet.idle') return 'clock'
  if (kind.startsWith('work.') || kind.startsWith('chat.')) return 'work'
  if (kind.startsWith('attention.')) return 'attention'
  if (kind.startsWith('social.')) return 'social'
  if (kind === 'pet.summon' || kind === 'pet.arrive') return 'house'
  return 'window'
}
function permittedSource(event: MindEvent) {
  if (!eventKinds.includes(event.kind)) return false
  if (event.source === 'house' && ['pet.idle', 'pet.head', 'pet.play', 'pet.land'].includes(event.kind)) return true
  return sourceFor(event.kind) === event.source
}
function validId(id: string) {
  return typeof id === 'string' && id.length > 0 && id.length <= 80
}
export interface ReceiveOptions extends MindContext {
  permitted?: boolean
  expectedVersion?: number
  expectedRole?: Role
  activity?: Activity
}
export function receive(state: MindState, config: PsychologyModule, event: MindEvent, now: number, options: ReceiveOptions = {}) {
  const rootId = event.rootId ?? event.eventId
  const trace: Trace = {
    traceId: rootId, before: state.version, after: state.version, reason: '',
    rules: [], effects: [], changes: [],
  }
  function reject(reason: string) {
    return {state, trace: {...trace, reason}}
  }
  if (state.paused || options.activity === 'offline') return reject('paused')
  if (options.permitted === false || !permittedSource(event)) return reject('forbidden')
  if (event.owner !== state.owner || (event.member ?? 0) !== 0) return reject('owner')
  if (options.expectedRole !== undefined && options.expectedRole !== event.role) return reject('role')
  if (event.revision !== undefined && event.revision !== state.revision ||
      options.expectedVersion !== undefined && options.expectedVersion !== state.version) return reject('revision')
  if (!validId(event.eventId) || !validId(rootId) || event.subject !== undefined && !validId(event.subject) ||
      event.sessionId !== undefined && !validId(event.sessionId)) return reject('id')
  const sequence = event.sequence ?? state.sequence + 1
  if (!Number.isSafeInteger(sequence) || sequence <= state.sequence) return reject('order')
  const {at, expires, phase, source, kind, role, subject, sessionId} = event
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(at) || !Number.isSafeInteger(expires) ||
      now < state.at || at < 0 || at > now || expires <= now || expires - at > (phase === 'instant' ? 3000 : 60_000)) {
    return reject('expired')
  }
  const seen = state.seen.filter(item => item.until > now)
  const prior = seen.find(item => item.source === event.source && item.id === event.eventId)
  if (phase === 'renew' || phase === 'end' || phase === 'cancel') {
    if (!prior?.lease || prior.lease <= now || prior.kind !== kind || prior.role !== role ||
        prior.rootId !== rootId || prior.subject !== subject || prior.sessionId !== sessionId || prior.at > at) return reject('inactive')
    if (phase === 'renew' && prior.lease >= expires) return reject('duplicate')
    const updated = {...prior, at, until: now + 60_000, lease: phase === 'renew' ? expires : undefined}
    const next = {...state, seen: seen.map(row => row === prior ? updated : row), sequence}
    // Lease maintenance must not invalidate an in-flight versioned proposal.
    return {state: next, trace: {...trace, reason: phase}}
  }
  if (phase !== 'instant' && phase !== 'start') return reject('phase')
  if (prior || seen.some(row => row.rootId === rootId && row.kind === kind)) return reject('duplicate')
  if (seen.length >= 128) return reject('overflow')
  seen.push({
    id: event.eventId, rootId, kind, source, role, subject, sessionId,
    at, until: now + 60_000, lease: phase === 'start' ? expires : undefined,
  })
  const before = project(state, config, at, options.activity)
  const updated = appraise(before, config, event, options, trace)
  const result = kind.endsWith('.completed') ? 'completed' as const : 'perceived' as const
  const record = {rootId, kind, role, subject, at: before.at, result, expires: before.at + 600_000, salience: 1}
  const next = project({...updated, seen, sequence, version: state.version + 1, recent: [...updated.recent.slice(-31), record]}, config, now, options.activity)
  return {state: next, trace: {...trace, reason: 'perceived', after: next.version}}
}
