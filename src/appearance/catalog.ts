import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { validateActionLibrary, type ActionId, type ActionLibrary, type ActionRule,
  type AtomicAction, type CompositeAction, type EntryPoint } from './actionProtocol'
import builtinActions from './builtinActions.json'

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
  const checked = validateActionLibrary(structuredClone(builtinActions))
  if (!checked.ok) throw new Error('内置动作库无效')
  return checked.value
}

// The browser has no installed packs, custom libraries, or desktop capability
// information. Each query returns a detached copy suitable for preview only.
export async function queryCatalog(filter: CatalogFilter = {}): Promise<CatalogSnapshot> {
  if (isTauri()) return invoke('query_action_catalog', { filter })
  const library = builtin()
  const items = library.atoms.map((atom): CatalogItem => ({
    sourceId: library.id, sourceKind: 'builtin', version: library.revision,
    actionId: atom.id, name: atom.name, tags: atom.tags, entries: atom.entries,
    slots: atom.requiredSlots ?? 1, broadcast: !!atom.broadcast, kind: 'atom', atom,
  })).filter(item =>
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
