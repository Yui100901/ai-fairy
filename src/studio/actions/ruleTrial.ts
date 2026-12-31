import { invoke, isTauri } from '@tauri-apps/api/core'
import type { ActionLibrary } from '../../appearance/actionProtocol'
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

// Send only synthetic timing and the draft's internal capability facts.
// The native scheduler and this preview share filtering and priority order.
export async function tryRules(library: ActionLibrary, input: Trial) {
  if (!isTauri()) return
  const targets = new Set(ruleTargets(library).map(t => t.id))
  const rules = library.rules.map(({id, action, event, condition, priority, weight, afterMs, cooldownMs}) => ({
    action,event,condition,priority,weight,afterMs,cooldownMs,
    hidden: library.hidden?.includes(id),
    unavailable: !targets.has(action) || library.hidden?.includes(action),
  }))
  const rows = await invoke<{order:number;reason:string}[]>('preview_action_rules',{rules,input})
  return rows.map(item=>({...item, rule:library.rules[item.order]!}))
}
