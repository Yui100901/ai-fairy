import type { PsychologyModule } from '../config'
import { clamp, type MindState } from './model'
import { needKeys, type Need, type NeedRule } from './options'

export type Activity = 'awake' | 'sleep' | 'offline'
const minute = 60_000
const dayMs = 1440 * minute

function urgency(current: number, rule: NeedRule, active: boolean) {
  return active ? current > (rule.exit ?? 35) : current >= (rule.enter ?? 70)
}
export function needRate(state: MindState, key: Need, rule: NeedRule, activity: Activity) {
  if (activity === 'offline' || state.paused || rule.enabled === false) return 0
  if (activity === 'sleep') return key === 'rest' ? -(rule.recoveryPerMinute ?? 0) : 0
  const factor = key === 'social' ? state.traits.extraversion : key === 'attention' ? state.traits.attachment : 50
  return (rule.perMinute ?? 0) * (0.5 + factor / 100)
}
export function advanceNeeds(state: MindState, config: PsychologyModule, ms: number, activity: Activity) {
  const needs: MindState['needs'] = {}
  const urgent: Need[] = []
  for (const key of needKeys) {
    const rule = config.needs?.[key]
    if (!rule || rule.enabled === false) continue
    const initial = state.needs[key] ?? rule.initial ?? 0
    const value = clamp(initial + ms / minute * needRate(state, key, rule, activity))
    needs[key] = value
    if (urgency(value, rule, state.urgent.includes(key))) urgent.push(key)
  }
  return {needs, urgent}
}
export function nextThresholdMs(state: MindState, config: PsychologyModule, key: Need, activity: Activity = 'awake') {
  const rule = config.needs?.[key]
  const value = state.needs[key]
  if (!rule || value === undefined) return
  const rate = needRate(state, key, rule, activity)
  const active = state.urgent.includes(key)
  if ((active && rate >= 0) || (!active && rate <= 0)) return
  const threshold = active ? rule.exit ?? 35 : rule.enter ?? 70
  return Math.max(0, Math.ceil((threshold - value) * minute / rate))
}

// Estimate demand without creating an opportunity or bypassing social consent.
export function demand(state: MindState, config: PsychologyModule, intentId: string) {
  return state.urgent.flatMap(key => {
    const rule = config.needs?.[key]
    if (!rule?.intents?.includes(intentId)) return []
    const usage = state.needUsage.find(record => record.need === key)
    const sameDay = usage && usage.day >= Math.floor(state.at / dayMs)
    const blocked = usage && state.at < usage.until ? 'cooldown'
      : (sameDay ? usage.count : 0) >= (rule.dailyLimit ?? Infinity) ? 'daily-limit' : undefined
    return [{ key, blocked, score: blocked ? 0 : (state.needs[key] ?? 0) / 100 }]
  })
}

// Called only after a matching, completed presentation. Continuous recovery
// has already been accounted for by the host's active-time intervals.
export function recoverNeeds(state: MindState, config: PsychologyModule, intentId: string) {
  const needs = {...state.needs}
  const needUsage = [...state.needUsage]
  const day = Math.floor(state.at / dayMs)
  for (const key of needKeys) {
    const rule = config.needs?.[key]
    if (!rule || needs[key] === undefined || rule.enabled === false) continue
    if (!rule.intents?.includes(intentId)) {
      needs[key] = clamp(needs[key] + (rule.cost ?? 0))
      continue
    }
    const index = needUsage.findIndex(row => row.need === key)
    const previous = needUsage[index]
    const count = previous && previous.day >= day ? previous.count : 0
    if (state.at < (previous?.until ?? 0) || count >= (rule.dailyLimit ?? Infinity)) continue
    const usage = {need: key, day, count: count + 1, until: state.at + (rule.cooldownMs ?? 0)}
    if (index < 0) needUsage.push(usage)
    else needUsage[index] = usage
    if (!rule.recoveryPerMinute) needs[key] = clamp(needs[key] - (rule.recovery ?? 0))
  }
  return {...state, ...advanceNeeds({...state, needs}, config, 0, 'awake'), needUsage}
}
