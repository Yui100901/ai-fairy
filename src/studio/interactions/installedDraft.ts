import { semanticId, type Hotspot } from '../../appearance/hotspots'
import { partById, type Part } from './parts'
import { capacity, duplicate, noteFor, type ZoneNote } from './zoneDraft'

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
  draft.zones.forEach((zone, i) => {
    const id = noteFor(zone, draft.notes[i], draft.parts).partId
    if (id && semanticId.test(id) && !partById(id) && !options.has(id))
      options.set(id, { id, name: id, base: zone.base })
  })
  return [...options.values()]
}

export function poseDraft(draft: InstalledDraft, action: string) {
  const { zones, notes, parts } = draft
  const reserved = zones.filter(z => z.action !== action).map(z => z.id)
  const selected: Hotspot[] = [], metadata: ZoneNote[] = []
  zones.forEach((z, i) => {
    if (z.action !== action) return
    selected.push(z)
    // An unfinished rename can temporarily collide with another pose's id.
    // It must not adopt that other pose's part or overwrite its mapping.
    metadata.push(noteFor(z, notes[i], reserved.includes(z.id) ? undefined : parts))
  })
  return { zones: selected, notes: metadata, reserved }
}

export function replacePose(draft: InstalledDraft, action: string, next: Hotspot[], updated: ZoneNote[]): InstalledDraft {
  const { zones, notes, parts } = draft
  const entries = Object.entries(parts)
  const owned = new Set(zones.filter(z => z.action === action).map(z => z.id))
  const reserved = new Set(zones.filter(z => z.action !== action).map(z => z.id))
  const pairs = entries.filter(([id]) => !owned.has(id) || reserved.has(id))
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
      metadata.push(notes[i] ?? noteFor(zone, undefined, parts))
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
  const metadata = zones.map((z, i) => notes[i] ?? noteFor(z, undefined, parts))
  return {
    zones: [...zones, copy.zone], notes: [...metadata, copy.note],
    parts: note.partId ? { ...parts, [copy.zone.id]: note.partId } : parts,
  }
}
