import type { Hotspot } from '../../appearance/hotspots'
import { capacity, duplicate, noteFor, type ZoneNote } from './zoneDraft'

export interface InstalledDraft {
  zones: Hotspot[]
  notes: ZoneNote[]
  parts: Record<string, string>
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

export function copyInto(draft: InstalledDraft, zone: Hotspot, note: ZoneNote, target: string, frame?: number): InstalledDraft {
  const { zones, notes, parts } = draft
  if (zones.length >= capacity) throw Error('全包最多 64 个热区，请合并或删减。')
  const copy = duplicate(zone, note, target, zones.map(z => z.id), frame)
  const metadata = zones.map((z, i) => notes[i] ?? noteFor(z, undefined, parts))
  return {
    zones: [...zones, copy.zone], notes: [...metadata, copy.note],
    parts: note.partId ? { ...parts, [copy.zone.id]: note.partId } : parts,
  }
}
