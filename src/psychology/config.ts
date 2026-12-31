import type { DevelopmentRule, EventKind, IntentOptions, MoodOptions, Needs } from './protocol'
import type { ActionId } from '../appearance/actionProtocol'

export const traitKeys = ['extraversion','courage','curiosity','friendliness','activity','sensitivity','attachment','mischief'] as const
export const emotionKeys = ['joy','sadness','anger','fear','surprise','curiosity','affection','jealousy','embarrassment','boredom'] as const
export type Trait = typeof traitKeys[number]
export type Emotion = typeof emotionKeys[number]
export type Traits = Record<Trait, number>
export type Emotions = Record<Emotion, number>
export interface Response {
  baseline?: number
  halfLifeMs?: number
  enter?: number
  exit?: number
  maxDelta?: number
}
export interface Curve { field: string; points: [number,number][] }
export interface Condition {
  field: string
  gte?: number
  lte?: number
  missing?: 'reject' | 'ignore'
}
export interface Conditions { all?: Condition[]; any?: Condition[] }
export interface Effect { field: string; delta: number; multiply?: Curve[] }
export interface Appraisal extends Conditions {
  id: string
  on: EventKind
  priority?: number
  group?: string
  effects: Effect[]
}
export interface Intent extends IntentOptions, Conditions {
  id: string
  on: EventKind
  weight: number
  score?: Curve[]
  expression: string
}
export const voiceStyles = {neutral:'', bright:'轻快', warm:'温柔', calm:'平静', serious:'认真'} as const
export interface VoiceRule extends Conditions {
  mode: 'follow' | 'relative' | 'fixed' | 'off'
  lineTag?: string
  speed?: number
  pitch?: number
  style?: keyof typeof voiceStyles
}
export interface Variant {
  sourceId: string
  actionId: ActionId
  weight: number
  allowFallback: boolean
  slots?: number
  roles?: ('initiator' | 'responder' | 'observer' | 'relay')[]
  interrupt?: 'yield' | 'whenIdle'
  intensityMin?: number
  intensityMax?: number
  voice?: VoiceRule[]
  lineTag?: string
}
export interface Expression { id: string; variants: Variant[] }
export interface SocialRule {
  id: string
  on: EventKind
  roles: {actor: 'previous.initiator'; guest: 'previous.responder'; helper: 'eligibleObserver'}
  observer: {sameScreen: true; distance: 'near'; limit: 1}
  offer: Conditions & {by: 'helper'; to: 'guest'}
  accept: Conditions & {by: 'guest'}
  program: string
  limits: {maxHops: 1; maxParticipants: 3; ttlMs: number; cooldownMs: number}
  onUnavailable: 'quiet'
}
export const limits = {
  idleRate: [0.5,2], chance: [0,1], temperature: [0.05,10],
  patience: [5,24], anger: [0,1], cling: [0,1], calmMs: [10000,120000],
  comfort: [1,4], flee: [0,1], escape: [0,1], invite: [0,1.5],
} as const
export type Setting = keyof typeof limits
export type Behavior = Partial<Record<Setting, number>>
export type Override = {mode:'off' | 'fixed' | 'relative'; value?:number}
export interface PsychologyModule {
  format: 'ai-fairy-psychology'
  version: 1
  id: string
  revision: number
  dependencies?: {sourceId:string; major:number; actions: ActionId[]}[]
  traits?: Partial<Traits>
  response?: Partial<Record<Emotion,Response>>
  behavior?: Behavior
  mood?: MoodOptions
  appraisal?: Appraisal[]
  intents?: Intent[]
  expressions?: Expression[]
  needs?: Needs
  development?: DevelopmentRule[]
  relationship?: {
    trustGiven?: number; trustReceived?: number; affection?: number; retreatFear?: number
    repeatFactor?: number; halfLifeMs?: number; windowMs?: number; cap?: number
    memoryRole?: 'initiator' | 'responder' | 'observer'
  }
  social?: SocialRule[]
}
export type ProgramId = 'greet' | 'paper' | 'relay' | 'comfort-in-place'
export interface ProgramBinding {
  version: 1
  enabled: boolean
  sourceId: string
  actionId: ActionId
  catalogRevision: number
  libraryRevision: number
  slots: number[]
  handoffs: string[]
  allowFallback: boolean
}
export const maxIdleStarts = 10_000
export interface IdlePolicy {
  window?: {startMinute: number; endMinute: number}
  maxPerDay?: number
}
export interface Local {
  idlePolicy?: IdlePolicy
  programs?: Partial<Record<ProgramId,ProgramBinding>>
  traits?: Partial<Traits>
  overrides?: Partial<Record<Setting,Override>>
  locked?: Trait[]
  growth?: 'off' | 'habits' | 'enabled'
  tracking?: boolean
  sourceName?: string
}
export interface Problem { path:string; ruleId?:string; message:string }
