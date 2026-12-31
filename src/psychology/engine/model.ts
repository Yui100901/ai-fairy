import type { Emotion, Emotions, Traits } from '../config'
import type { Opportunity } from '../../runtime/opportunity'
import type { EventKind, Need } from './options'

export type Role = 'initiator' | 'responder' | 'observer'
export interface MindEvent extends Omit<Opportunity, 'petId' | 'name' | 'member' | 'phase'> {
  owner: string
  member?: number
  kind: EventKind
  phase: Opportunity['phase'] | 'cancel'
  rootId?: string
  sessionId?: string
  role?: Role
  subject?: string
  revision?: number
  sequence?: number
}
export interface MindContext {
  relationship?: Partial<Record<'trust' | 'affection' | 'fear' | 'dependence' | 'rivalry' | 'resentment' | 'familiarity', number>>
  memory?: Record<string, number>
  intensity?: number
}
export interface Trace {
  traceId: string
  before: number
  after: number
  reason: string
  rules: {id: string; result: 'matched' | 'condition' | 'exclusive'}[]
  effects: {
    id: string
    field: string
    delta: number
    factors: {field: string; input?: number; factor: number}[]
  }[]
  changes: {key: Emotion; before: number; requested: number; applied: number; after: number}[]
}
export interface Origin {
  key: string
  effects: Partial<Emotions>
}
export interface Recent {
  rootId: string
  kind: EventKind
  subject?: string
  role?: Role
  result: 'perceived' | 'completed'
  at: number
  expires: number
  salience: number
}
interface Seen {
  id: string
  source: MindEvent['source']
  kind: EventKind
  rootId: string
  role?: Role
  subject?: string
  sessionId?: string
  at: number
  until: number
  lease?: number
}
interface History {
  decisionId: string
  intentId: string
  at: number
  until: number
  expires: number
  status: 'playing' | 'cancelled' | 'completed'
}
interface NeedUsage {
  need: Need
  until: number
  day: number
  count: number
}
export interface MindState {
  owner: string
  version: number
  revision: number
  at: number
  traits: Traits
  emotion: Emotions
  active: Emotion[]
  mood: { valence: number; arousal: number }
  needs: Partial<Record<Need, number>>
  urgent: Need[]
  needUsage: NeedUsage[]
  origins: Origin[]
  recent: Recent[]
  seen: Seen[]
  history: History[]
  paused: boolean
  sequence: number
}
export const clamp = (n: number, min = 0, max = 100) => Math.min(max, Math.max(min, n))
export const currentTime = (state: MindState, now: number) =>
  Number.isSafeInteger(now) ? Math.max(state.at, now) : state.at
