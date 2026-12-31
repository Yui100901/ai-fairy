import type { PsychologyModule } from '../config'
import {
  activeFeelings, advanceNeeds, decide, initialState, project, receive, sourceFor, type DecisionOptions,
  type EventKind, type MindState,
} from '../engine'

export function trialCopy(state: MindState, config: PsychologyModule): MindState {
  // Rebuild from numeric fields only. Never clone event, ownership or contact IDs.
  const base = initialState(config, 'solo')
  const emotion = {...state.emotion}
  const safe = {...base, traits: {...state.traits}, emotion, mood: {...state.mood}, needs: {...state.needs},
    active: activeFeelings(config, {emotion, active: state.active}), urgent: [...state.urgent]}
  return {...safe, ...advanceNeeds(safe, config, 0, 'awake')}
}

// Each owner's independent stream has a stable, seekable position.
export function trialDraw(seed: number, position: number, owner = 0) {
  let x = (seed + Math.imul(position + 1, 0x9e3779b9) + Math.imul(owner, 0x85ebca6b)) >>> 0
  x = Math.imul(x ^ x >>> 16, 0x21f0aaad)
  x = Math.imul(x ^ x >>> 15, 0x735a2d97)
  return ((x ^ x >>> 15) >>> 0) / 4294967296
}
export interface TrialInput {
  kind: EventKind
  waitMs: number
  seed: number
  index: number
  trust?: number
  chance?: number
  blocked?: string
  resolve?: DecisionOptions['resolve']
  random?: () => number
}
export function trialStep(before: MindState, config: PsychologyModule, input: TrialInput) {
  const {kind, seed, index, trust, chance, resolve, blocked} = input
  const at = before.at + input.waitMs
  const state = project(before, config, at)
  const eventId = 'test-' + (state.sequence + 1)
  const context = {relationship: trust === undefined ? undefined : {trust}}
  const result = receive(state, config, {
    owner: state.owner, kind, at, expires: at + 3000, phase: 'instant',
    source: sourceFor(kind), eventId, subject: kind.startsWith('social.') ? 'peer' : undefined,
  }, at, context)
  const decision = decide(result.state, config, kind, {
    ...context, chance, randomIndex: index, traceId: eventId, resolve,
    random: input.random ?? (() => trialDraw(seed, index)),
    blocked: result.trace.reason === 'perceived' ? blocked : result.trace.reason,
  })
  return {...result, decision, kind}
}
export type TrialResult = ReturnType<typeof trialStep>
