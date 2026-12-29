import type { ActionLibrary, ActionRule } from '../../appearance/actionProtocol'
import { ruleTargets } from './builder'

export interface Trial {
  event: string
  elapsed: number
  sinceLast: number
  near: boolean
  familiar: boolean
  alone: boolean
  busy: boolean
}

// Dry runs have no live clock, event bus, permissions or cooldown store.
export function tryRules(library: ActionLibrary, input: Trial) {
  const targets = new Set(ruleTargets(library).map(t => t.id))
  const excluded = (rule: ActionRule): string => {
    if (library.hidden?.includes(rule.id)) return '规则模板已隐藏'
    if (rule.event !== input.event) return '事件不匹配'
    if (input.busy) return '角色忙碌'
    if (!targets.has(rule.action) || library.hidden?.includes(rule.action)) return '没有可用的单宠规则入口'
    if (rule.condition && rule.condition !== 'always' && !input[rule.condition]) return '条件未满足'
    if ((rule.afterMs ?? 0) > input.elapsed) return '等待时间未满'
    if ((rule.cooldownMs ?? 0) > input.sinceLast) return '仍在冷却'
    if (!rule.weight && rule.weight !== undefined) return '权重为零'
    return ''
  }
  const candidates = library.rules.map((rule, order) => ({ rule, order, reason: excluded(rule) }))
    .sort((a, b) => (b.rule.priority ?? 0) - (a.rule.priority ?? 0) || a.order - b.order)
  const first = candidates.find(item => !item.reason)
  const seen = new Set<string>()
  for (const item of candidates) {
    if (item.reason) continue
    if ((item.rule.priority ?? 0) !== (first?.rule.priority ?? 0)) item.reason = '优先级较低'
    else if (seen.has(item.rule.action)) item.reason = '本次已选过同一目标'
    else seen.add(item.rule.action)
  }
  return candidates
}
