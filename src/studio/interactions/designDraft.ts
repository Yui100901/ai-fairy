import { validHotspots } from '../../appearance/hotspots'
import type { Interactions, PartDesign } from '../../appearance/partBindings'
import type { SpatialZone } from '../../appearance/spatial'
import type { Pack } from '../../wardrobe/Preview'
import type { InstalledDraft } from './installedDraft'
import type { RuleSuggestion } from './installedVision'
import { inFrame, noteFor } from './zoneDraft'

type Notes = NonNullable<PartDesign['notes']>
export interface Sheet {
  design: PartDesign | null
  flat: InstalledDraft
  spatial: SpatialZone[]
  // Undoable editor state only. Never part of a trial, save or export.
  suggestions: RuleSuggestion[]
}

// Keep per-row annotations until IDs are valid. A temporary duplicate while
// renaming must not replace a mark attached to a different pose or 3D zone.
export function sheet(pack: Pack, design: PartDesign | null): Sheet {
  const zones = design?.hotspots ?? pack.hotspots ?? []
  const parts = (design?.hotspots ? design.interactions.zones : pack.interactions?.zones) ?? {}
  const spatial = (design?.replaceSpatial ? design.interactions.spatial : pack.interactions?.spatial) ?? []
  const notes = zones.map(z => noteFor(z, design?.notes?.[z.id], parts))
  return { design, flat: { zones, parts, notes }, spatial, suggestions: [] }
}

export function updateTable(current: Sheet, packId: string, interactions: Interactions): Sheet {
  return { ...current, design: { ...current.design, packId, interactions } }
}

export function updateFlat(current: Sheet, packId: string, flat: InstalledDraft, added: RuleSuggestion[] = []): Sheet {
  const notes: Notes = Object.fromEntries(flat.zones.map((z, i) => {
    const { source, locked } = noteFor(z, flat.notes[i])
    return [z.id, { source, locked }]
  }))
  for (const z of current.spatial) {
    const mark = current.design?.notes?.[z.id]
    if (mark) notes[z.id] = mark
  }
  const design = { ...current.design, packId, hotspots: flat.zones, notes,
    interactions: { ...current.design?.interactions, zones: flat.parts } }
  const suggestions = [...current.suggestions, ...added].filter(item => flat.zones.some(z =>
    z.id === item.zoneId && flat.parts[z.id] === item.partId && inFrame(z, item.action, item.frame) &&
    z.accepts.includes('touch')))
  return { design, flat, spatial: current.spatial, suggestions }
}

export function updateSpatial(current: Sheet, packId: string, spatial: SpatialZone[],
  id?: string, change?: Partial<Notes[string]>): Sheet {
  const notes: Notes = Object.assign(Object.create(null), current.design?.notes)
  for (const z of current.spatial) {
    if (!spatial.some(item => item.id === z.id)) delete notes[z.id]
  }
  if (id && change) {
    const old = Object.hasOwn(notes, id) ? notes[id] : undefined
    notes[id] = { source: 'author', locked: false, ...old, ...change }
  }
  const design = { ...current.design, packId, notes, replaceSpatial: true,
    interactions: { ...current.design?.interactions, spatial } }
  return { ...current, design, spatial }
}

export function draftError(current: Sheet) {
  const ids = [...current.flat.zones, ...current.spatial].map(z => z.id)
  if (new Set(ids).size !== ids.length) return '热区和三维绑定的编号必须唯一。'
  if (!validHotspots(current.flat.zones)) return '请检查二维热区的编号、帧范围和位置。'
}

export interface History {
  past: Sheet[]
  present: Sheet
  future: Sheet[]
  version: number
}

export function changeSheet(state: History, next: Sheet | 'undo' | 'redo'): History {
  const { past, present, future } = state
  const version = state.version + 1
  if (next === 'undo') return past.length ? { past: past.slice(0, -1), present: past.at(-1)!,
    future: [present, ...future], version } : state
  if (next === 'redo') return future.length ? { past: [...past, present], present: future[0]!,
    future: future.slice(1), version } : state
  return { past: [...past.slice(-39), present], present: next, future: [], version }
}
