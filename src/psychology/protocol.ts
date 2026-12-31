// Enumerated host facts only. A recipe can subscribe, never manufacture an event.
export const eventKinds = [
  'pet.summon', 'pet.head', 'pet.play', 'pet.land', 'pet.idle', 'pet.arrive', 'pet.interaction',
  'attention.near', 'attention.drag', 'attention.typing', 'work.phase', 'social.encounter',
  'touch.poke.confirmed', 'touch.soothe.confirmed', 'lift.start', 'lift.shake.confirmed',
  'lift.held', 'lift.release.gentle', 'social.ball.near', 'social.threat.started',
  'social.watch.started', 'social.cooperation.completed', 'social.retreat.completed',
  'social.comfort.completed', 'social.relay.completed', 'work.started', 'work.completed',
  'work.failed', 'work.running', 'work.waiting', 'chat.thinking', 'chat.replied',
  'chat.failed', 'chat.speaking', 'chat.ended',
] as const
export type EventKind = typeof eventKinds[number]

export const needKeys = ['rest', 'play', 'social', 'attention', 'exploration', 'safety', 'food'] as const
export type Need = typeof needKeys[number]
export interface NeedRule {
  enabled?: boolean
  initial?: number
  perMinute?: number
  cost?: number
  recovery?: number
  recoveryPerMinute?: number
  enter?: number
  exit?: number
  intents?: string[]
  cooldownMs?: number
  dailyLimit?: number
}
export type Needs = Partial<Record<Need, NeedRule>>
export interface DevelopmentRule {
  id: string
  on: EventKind
  trait: string
  minSessions: number
  minDays: number
  minPartners: number
  step: number
  limit: number
  halfLifeMs: number
}
export interface MoodOptions {
  halfLifeMs?: number
}
export interface IntentOptions {
  priority?: number
  inertia?: number
  repeatPenalty?: number
  preference?: number
  cooldownMs?: number
  fixedWeight?: number
}
