import { traitKeys, type Local, type PsychologyModule, type Trait, type Traits } from '../config'
import { clamp } from './model'
import type { EventKind } from './options'

export interface Habit {
  ruleId: string
  subject: string
  at: number
  value: number
  sessions: number
  days: number[]
}
export interface DevelopmentState {
  owner: string
  watermark: number
  day: number
  offsets: Partial<Traits>
  lastStep: Partial<Record<Trait, number>>
  habits: Habit[]
}
export function emptyDevelopment(owner: string): DevelopmentState {
  return {owner, watermark: 0, day: 0, offsets: {}, lastStep: {}, habits: []}
}
export interface Evidence {
  owner: string
  subject: string
  sequence: number
  at: number
  day: number
  kind: EventKind
  completed: boolean
}
export interface GrowthOptions {
  mode: Local['growth']
  permitted: boolean
  locked?: readonly Trait[]
}
export function habitValue(habit: Habit, now: number, halfLifeMs: number) {
  return habit.value * Math.pow(.5, Math.max(0, now - habit.at) / halfLifeMs)
}
// The coordinator supplies a monotonically increasing completion sequence.
// Never derive it from visual frames, wall time, chat or UI interaction.
export function grow(previous: DevelopmentState, config: PsychologyModule, event: Evidence,
  options: GrowthOptions): DevelopmentState {
  const {owner, subject, sequence, at, day, kind} = event
  if (previous.owner !== owner || !subject || subject === owner || !Number.isSafeInteger(sequence) ||
      sequence <= previous.watermark || !Number.isSafeInteger(day) || day < 0 || !Number.isSafeInteger(at) || at < 0) return previous
  const next = {...previous, watermark: sequence, day: Math.max(previous.day, day)}
  if (!options.permitted || !options.mode || options.mode === 'off' || !event.completed || day < previous.day ||
      !['social.cooperation.completed', 'social.relay.completed', 'social.comfort.completed'].includes(kind)) return next
  for (const rule of config.development ?? []) {
    const trait = traitKeys.find(key => key === rule.trait)
    if (!trait || rule.on !== kind || options.locked?.includes(trait)) continue
    const match = (row: Habit) => row.subject === subject && row.ruleId === rule.id
    const old = next.habits.find(match)
    if (old && at < old.at) continue
    const current = old ? habitValue(old, at, rule.halfLifeMs) : 0
    const prior = current >= .01 ? old : undefined
    const days = [...new Set([...(prior?.days ?? []), day])].slice(-365)
    const sessions = Math.min(1000, (prior?.sessions ?? 0) + 1)
    const value = clamp(current + 10 / Math.sqrt(sessions))
    const habit = {ruleId: rule.id, subject, at, value, days, sessions}
    next.habits = [...next.habits.filter(row => !match(row)), habit].slice(-256)
    if (options.mode !== 'enabled' || (next.lastStep[trait] ?? -1) >= day) continue
    const evidence = next.habits.filter(row => row.ruleId === rule.id && habitValue(row, at, rule.halfLifeMs) >= .01)
    if (evidence.length < rule.minPartners || new Set(evidence.flatMap(row => row.days)).size < rule.minDays ||
        evidence.reduce((sum, row) => sum + row.sessions, 0) < rule.minSessions) continue
    const limit = Math.min(rule.limit, 15)
    const offset = clamp((next.offsets[trait] ?? 0) + clamp(rule.step, -1, 1), -limit, limit)
    next.offsets = {...next.offsets, [trait]: offset}
    next.lastStep = {...next.lastStep, [trait]: day}
  }
  return next
}

export function clearHabits(state: DevelopmentState, subject?: string): DevelopmentState {
  return {...state, habits: subject ? state.habits.filter(row => row.subject !== subject) : []}
}
export function resetGrowth(state: DevelopmentState, trait?: Trait): DevelopmentState {
  const offsets = {...state.offsets}
  if (trait) delete offsets[trait]
  return {...state, offsets: trait ? offsets : {}}
}
