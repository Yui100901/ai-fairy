import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { type ActionId, type ActionLibrary, type ActionRule,
  type AtomicAction, type CompositeAction, type EntryPoint } from './actionProtocol'
import { builtinLibrary } from './builtinLibrary'

export interface CatalogFilter {
  sourceId?: string
  actionId?: ActionId
  entry?: EntryPoint
  tag?: string
  slots?: number
  event?: string
}

export type SourceKind = 'builtin' | 'pack' | 'library' | 'studio'
export interface CatalogItem {
  sourceId: string
  sourceKind: SourceKind
  packId?: string
  version: number
  actionId: ActionId
  name: string
  tags: string[]
  entries: EntryPoint[]
  slots: number
  broadcast: boolean
  kind: 'atom' | 'composite' | 'rule'
  reason?: string
  atom?: AtomicAction
  composite?: CompositeAction
  rule?: ActionRule
}
export interface CatalogSnapshot { revision: number; items: CatalogItem[] }
export interface CatalogChange { revision: number; removed?: string }

function builtin(): ActionLibrary {
  return structuredClone(builtinLibrary)
}

// The browser has no installed packs, custom libraries, or desktop capability
// information. Each query returns a detached copy suitable for preview only.
export async function queryCatalog(filter: CatalogFilter = {}): Promise<CatalogSnapshot> {
  if (isTauri()) return invoke('query_action_catalog', { filter })
  return builtinSnapshot(filter)
}

export function builtinSnapshot(filter: CatalogFilter = {}): CatalogSnapshot {
  const library = builtin()
  const items = library.atoms.map((atom): CatalogItem => ({
    sourceId: library.id, sourceKind: 'builtin', version: library.revision,
    actionId: atom.id, name: atom.name, tags: atom.tags, entries: atom.entries,
    slots: atom.requiredSlots ?? 1, broadcast: !!atom.broadcast, kind: 'atom', atom,
  })).concat(library.composites.map((composite): CatalogItem => ({
    sourceId: library.id, sourceKind: 'builtin', version: library.revision,
    actionId: composite.id, name: composite.name, tags: composite.tags, entries: composite.entries,
    slots: composite.slots, broadcast: false, kind: 'composite', composite,
  }))).filter(item =>
    (filter.sourceId == null || filter.sourceId === item.sourceId) &&
    (filter.actionId == null || filter.actionId === item.actionId) &&
    (filter.entry == null || item.entries.includes(filter.entry)) &&
    (filter.tag == null || item.tags.includes(filter.tag)) &&
    (filter.slots == null || filter.slots === item.slots) && filter.event == null)
  return { revision: library.revision, items }
}

export async function readLibrary(sourceId: string): Promise<ActionLibrary> {
  if (isTauri()) return invoke('read_action_library', { sourceId })
  if (sourceId !== 'builtin') throw new Error('网页预览只提供内置动作')
  return builtin()
}

export async function onCatalogChanged(listener: (change: CatalogChange) => void): Promise<() => void> {
  if (!isTauri()) return () => {}
  return listen<CatalogChange>('action-catalog-changed', event => listener(event.payload))
}

export interface RuleOverride {
  petId: string
  appearanceId: string
  sourceId: string
  actionId: ActionId
  ruleId: ActionId
  event: string
  enabled: boolean
  priority: number
  weight: number
  cooldownMs: number
  afterMs: number
  allowFallback: boolean
  order: number
  condition?: ActionRule['condition']
}
interface Revisions {
  profileRevision: number
  catalogRevision: number
}
export type RulePatch = RuleOverride & Revisions & { remove?: boolean }
export interface BindingCandidate {
  asset?: string
  clip?: number
  firstFrame?: number
  lastFrame?: number
  inMs?: number
  outMs?: number
  weight?: number
  mode?: 'once' | 'loop' | 'hold'
  markers?: { id: string; atMs: number; x?: number; y?: number; node?: string; bone?: string }[]
}
export interface BindingPatch extends Revisions {
  petId: string
  appearanceId: string
  sourceId: string
  actionId: ActionId
  work?: boolean
  change: { type: 'inherit' | 'skip' } | { type: 'replace'; candidates: BindingCandidate[] }
}
export type BindingLayer = null | 'skip' | BindingCandidate[]
export async function readBindings(petId: string, packId: string, actionId: ActionId, sourceId: string): Promise<[BindingLayer, BindingLayer]> {
  return isTauri() ? invoke('read_action_bindings', { petId, packId, actionId, sourceId }) : [null, null]
}
export async function patchBinding(patch: BindingPatch): Promise<number> {
  if (!isTauri()) throw new Error('请在桌面版修改精灵的动作映射')
  return invoke('patch_action_binding', { patch })
}
export async function listRules(petId: string): Promise<RuleOverride[]> {
  return isTauri() ? invoke('list_action_rules', { petId }) : []
}
export async function patchRule({ profileRevision, catalogRevision, remove, ...rule }: RulePatch): Promise<number> {
  if (!isTauri()) throw new Error('请在桌面版修改精灵的行为规则')
  return invoke('patch_action_rule', { patch: { rule, profileRevision, catalogRevision, remove: !!remove } })
}
