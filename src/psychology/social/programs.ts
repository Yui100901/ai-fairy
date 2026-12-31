import type { ActionId, ActionLibrary } from '../../appearance/actionProtocol'
import { builtinLibrary } from '../../appearance/builtinLibrary'
import type { ProgramId, ProgramBinding } from '../config'
import contracts from './contracts.json'

export const programContracts = contracts.programs
export interface ProgramTrack {
  program: ProgramId
  actionId: ActionId
  slot: number
  segment: number
  durationMs: number
  steps: { atMs: number; durationMs: number; action?: ActionId; text?: string }[]
}

// A library can be rehearsed without a binding. Social permission comes
// exclusively from a separate, explicit assignment in the owner's profile.
export function checkProgram(program: ProgramId, binding: ProgramBinding, library: ActionLibrary,
  catalogRevision: number): string | undefined {
  const contract = programContracts[program]
  if (!contract || binding.version !== contracts.version) return '节目契约版本不兼容'
  if (!binding.enabled) return '仅可试演，未启用本只节目'
  if (binding.catalogRevision !== catalogRevision || binding.libraryRevision !== library.revision) return '目录或动作库已更新，请重新检查'
  const action = library.composites.find(item => item.id === binding.actionId)
  if (!action || library.id !== binding.sourceId || library.hidden?.includes(action.id)) return '组合已下架或来源不符'
  if (!action.entries.includes('demo')) return '组合须可在舞台检查'
  const count = contract.roles.length
  if (action.slots !== count || binding.slots.length !== count ||
    !contract.roles.every((_, i) => binding.slots.includes(i))) return '角色人数错误或槽位重复'
  if (binding.handoffs.length !== contract.handoffs) return '缺交接标记或标记数量错误'
  if (action.segments.length !== contract.segments) return '分段数量与节目不符'
  for (const [i, segment] of action.segments.entries()) {
    const next = segment.next ?? []
    if (segment.choice || next.length > 1 || next.some(n => n.when || n.id !== action.segments[i+1]?.id)) return '仅支持无分支的分段'
    const pair = binding.slots.slice(i, i+2)
    if (new Set(segment.steps.map(s=>s.id)).size !== segment.steps.length) return '分段内步骤编号必须唯一'
    if (segment.steps.some(step => step.slot === undefined || !pair.includes(step.slot) ||
      (step.kind==='dialogue' && step.action) || step.optional || step.marker || step.prop || step.route ||
      !contract.channels.includes(step.kind))) return '只允许必需的分角色姿态和台词'
    for (const slot of pair) {
      const body = segment.steps.filter(s => s.slot === slot && s.kind === 'body').sort((a,b) => a.atMs-b.atMs)
      let end = 0
      for (const step of body) {
        if (step.atMs !== end || !step.durationMs) return '角色 ' + (slot+1) + ' 姿态时间重叠或中断'
        end += step.durationMs
        if (!step.action || library.hidden?.includes(step.action)) return '角色 ' + (slot+1) + ' 姿态不可用'
        const atom = library.atoms.find(a => a.id === step.action)
        const builtIn = (id?: ActionId) => id?.startsWith('core:') && !library.hidden?.includes(id) && builtinLibrary.atoms.some(a => a.id === id)
        if (!builtIn(step.action) && !(binding.allowFallback && builtIn(atom?.fallback))) return '角色 ' + (slot+1) + ' 形象不支持此姿态'
      }
      if (end !== segment.durationMs || end <= 0) return '角色 ' + (slot+1) + ' 未完整覆盖本段'
      if (contract.handoffs && slot === binding.slots[i+1] && !body.some(step =>
        step.id === binding.handoffs[i] && step.action === 'core:playing' && step.atMs > 0)) return '缺接收方交接标记，须绑定段内玩耍姿态'
    }
  }
}
