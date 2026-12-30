import { actionNames, actionPose, type Action } from '../appearance/actions'
import { labels, type Detail, type Phase, type WorkSnapshot } from './model'

export const details = { testing: '运行测试', compacting: '压缩整理', workspace: '创建工作区', assisting: '子任务协作' }
export const tiers = { single: '一项工作', double: '两项并行', group: '三项及以上' }
export const slots = { ...labels, ...tiers, ...details }
export type Slot = keyof typeof slots
export type Mapping = Partial<Record<Slot, Action>>
export type VisualCue = { atom: Action; slot: Slot }

const defaults: Record<Detail | keyof typeof tiers, Action> = {
  single: 'thinking', double: 'listening', group: 'playing',
  testing: 'listening', compacting: 'moving', workspace: 'dragging', assisting: 'playing',
}
export const bodies = Object.entries(actionNames) as [Action, string][]
function known(atom: unknown): atom is Action {
  return typeof atom === 'string' && Object.hasOwn(actionNames, atom)
}

export function validCue(input: unknown): input is VisualCue {
  const raw = input as VisualCue
  return !!raw && known(raw.atom) && typeof raw.slot === 'string' && Object.hasOwn(slots, raw.slot)
}

// Presentation never changes the actual signal, its lifetime, or permission.
export function selectCue(phase: Phase, tier: number, detail: Detail | undefined, prefs: Mapping): VisualCue | undefined {
  const active = phase === 'busy' || phase === 'thinking'
  const level = tier >= 3 ? 'group' : tier === 2 ? 'double' : 'single'
  const slot = active ? detail ?? level : phase
  const atom = prefs[slot] ?? (active && detail ? prefs[level] : undefined) ?? prefs[phase] ??
    (Object.hasOwn(defaults, slot) ? defaults[slot as keyof typeof defaults] : undefined)
  return known(atom) ? { slot, atom } : undefined
}

export function cueFor(snapshot: WorkSnapshot, prefs: Mapping) {
  return snapshot.phase && selectCue(snapshot.phase, snapshot.tier, snapshot.detail, prefs)
}

export function withCue<T extends { action: string; message: string }>(base: T, cue?: VisualCue) {
  if (!cue) return base
  const extra = Object.hasOwn(labels, cue.slot) || cue.slot === 'single' ? '' : ' · ' + slots[cue.slot]
  return { ...base, action: cue.atom, pose: actionPose(cue.atom), message: base.message + extra }
}

const key = (id: string) => 'ai-fairy.work.visual.v1.' + id
export function readMapping(id: string): Mapping {
  const stored: Mapping = {}
  try {
    const raw = JSON.parse(localStorage.getItem(key(id)) ?? '{}')
    for (const slot of Object.keys(slots) as Slot[]) if (known(raw?.[slot])) stored[slot] = raw[slot]
  } catch { /* Missing storage and invalid legacy data both use the built-in mapping. */ }
  return stored
}

export function saveMapping(id: string, value: Mapping) {
  try {
    if (Object.keys(value).length) localStorage.setItem(key(id), JSON.stringify(value))
    else localStorage.removeItem(key(id))
    return true
  } catch { return false }
}
