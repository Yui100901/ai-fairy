import { semanticId, type Hotspot } from '../../appearance/hotspots'
import { partById, type Part } from './parts'
import { capacity, duplicate, rowNotes, type ZoneNote } from './zoneDraft'

export interface InstalledDraft {
  zones: Hotspot[]
  notes: ZoneNote[]
  parts: Record<string, string>
}

// A label is attached to the logical part, never to an action or a local
// hotspot id. Also expose valid free-form bindings from other poses.
export function reusableParts(draft: InstalledDraft, declared: readonly Part[] = []) {
  const options = new Map<string, Part>()
  for (const part of declared) {
    if (semanticId.test(part.id) && !partById(part.id)) options.set(part.id, part)
  }
  const notes = rowNotes(draft.zones, draft.notes, draft.parts)
  draft.zones.forEach((zone, i) => {
    const id = notes[i]!.partId
    if (id && semanticId.test(id) && !partById(id) && !options.has(id))
      options.set(id, { id, name: id, base: zone.base })
  })
  return [...options.values()]
}

export function poseDraft(draft: InstalledDraft, action: string) {
  const { zones, notes, parts } = draft
  const reserved = zones.filter(z => z.action !== action).map(z => z.id)
  const rows = rowNotes(zones, notes, parts)
  const selected: Hotspot[] = [], metadata: ZoneNote[] = []
  zones.forEach((z, i) => {
    if (z.action !== action) return
    selected.push(z)
    metadata.push(rows[i]!)
  })
  return { zones: selected, notes: metadata, reserved }
}

export function replacePose(draft: InstalledDraft, action: string, next: Hotspot[], updated: ZoneNote[]): InstalledDraft {
  const { zones, notes, parts } = draft
  const rows = rowNotes(zones, notes, parts)
  const entries = Object.entries(parts)
  const owned = new Set(zones.filter(z => z.action === action).map(z => z.id))
  const reserved = new Set(zones.filter(z => z.action !== action).map(z => z.id))
  const pairs = entries.filter(([id]) => !owned.has(id))
  const result: Hotspot[] = [], metadata: ZoneNote[] = []
  const removing = zones.filter(z => z.action === action).length > next.length
  let index = 0
  function take() {
    const zone = next[index]!, note = updated[index++]!
    result.push(zone)
    metadata.push(note)
    if (note.partId && !reserved.has(zone.id)) pairs.push([zone.id, note.partId])
  }
  zones.forEach((zone, i) => {
    if (zone.action !== action) {
      result.push(zone)
      // Switching poses can make the unedited row the sole owner of an
      // old duplicate. Recover its own binding instead of the stale key.
      const note = rows[i]!
      metadata.push(note)
      if (owned.has(zone.id) && note.partId) pairs.push([zone.id, note.partId])
    } else if (!removing || next.includes(zone)) take()
  })
  while (index < next.length) take()
  return { zones: result, notes: metadata, parts: Object.fromEntries(pairs) }
}

export function copyInto(draft: InstalledDraft, zone: Hotspot, note: ZoneNote, target: string, frame?: number,
  reservedIds: readonly string[] = []): InstalledDraft {
  const { zones, notes, parts } = draft
  if (zones.length >= capacity) throw Error('全包最多 64 个热区，请合并或删减。')
  const copy = duplicate(zone, note, target, [...zones.map(z => z.id), ...reservedIds], frame)
  const metadata = rowNotes(zones, notes, parts)
  return {
    zones: [...zones, copy.zone], notes: [...metadata, copy.note],
    parts: note.partId ? { ...parts, [copy.zone.id]: note.partId } : parts,
  }
}
