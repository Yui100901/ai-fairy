import { semanticId, validHotspots, type Hotspot } from '../../appearance/hotspots'
import type { PartCandidate } from './recognition'

// Parallel to the editor's hotspots. None of this private draft state is a
// field of a v3 hotspot (and two temporarily invalid ids can be the same).
export interface ZoneNote {
  partId?: string
  source: 'manual' | 'author' | 'offline' | 'ai'
  locked: boolean
}
export const sources = { manual: '手动', author: '作者', offline: '离线识别', ai: 'AI 辅助' }
export const uses = { touch: '触摸', grip: '抓取', prop: '道具' }
export const capacity = 64

export function noteFor(zone: Hotspot, note?: ZoneNote, parts?: Readonly<Record<string, string>>): ZoneNote {
  const partId = parts && Object.hasOwn(parts, zone.id) ? parts[zone.id] : note?.partId
  return { source: note?.source ?? 'author', locked: !!note?.locked, partId }
}

// A partially typed id can belong to several rows. Only a unique id can
// hydrate a row from the map. Until then each row retains its own note.
export function rowNotes(zones: readonly Hotspot[], notes: readonly (ZoneNote | undefined)[],
  parts?: Readonly<Record<string, string>>) {
  const bindings = { ...parts }
  const seen = new Set<string>()
  for (const { id } of zones) {
    if (seen.has(id)) delete bindings[id]
    seen.add(id)
  }
  return zones.map((zone, i) => {
    const note = notes[i]
    if (note && (!Object.hasOwn(bindings, zone.id) || note.partId === bindings[zone.id])) return note
    return noteFor(zone, note, bindings)
  })
}

export function inFrame(zone: Hotspot, action: string, frame: number) {
  return zone.action === action &&
    (zone.firstFrame === undefined || frame >= zone.firstFrame && frame <= zone.lastFrame!)
}

export function checkZone(zone: Hotspot, action: string, first: number, last: number, taken: string[]) {
  if (!semanticId.test(zone.id)) return '编号限 1–64 个字母、数字、下划线或短横线。'
  if (taken.includes(zone.id)) return '热区编号与其他位置重复，请更换编号。'
  if (!zone.accepts.length) return '请至少选择一种用途。'
  if (!Number.isInteger(zone.priority) || zone.priority < 0 || zone.priority > 255)
    return '优先级须为 0–255 之间的整数。'
  if (zone.firstFrame !== undefined && !(Number.isInteger(zone.firstFrame) && Number.isInteger(zone.lastFrame) &&
      zone.firstFrame >= first && zone.firstFrame <= zone.lastFrame! && zone.lastFrame! <= last))
    return '帧段须在 ' + first + '–' + last + ' 之间，且末帧不早于首帧。'
  if (!validHotspots([zone], id => id === action ? { first, last } : undefined))
    return '热区须在画面内，宽高必须大于 0。'
}

export function freeId(preferred: string, used: readonly string[]) {
  if (!used.includes(preferred)) return preferred
  for (let i = 2; ; i++) {
    const suffix = '-' + i
    const id = preferred.slice(0, 64 - suffix.length) + suffix
    if (!used.includes(id)) return id
  }
}

export function duplicate(zone: Hotspot, note: ZoneNote, action: string, used: readonly string[], frame?: number) {
  const id = freeId(zone.id, used)
  const copy: Hotspot = { ...zone, id, action, firstFrame: frame, lastFrame: frame, accepts: [...zone.accepts] }
  return { zone: copy, note: { ...note, source: 'manual', locked: false } as ZoneNote }
}

// Only geometry crosses the boundary from a candidate into a live draft.
// New zones always follow existing ones at minimum priority. An accepted
// suggestion from a strip is specific to the displayed playback frame.
export function adopt(candidates: readonly PartCandidate[], action: string, used: readonly string[], frame?: number) {
  const zones: Hotspot[] = [], notes: ZoneNote[] = []
  const ids = [...used]
  for (const { x, y, width, height, base, shape, partId } of candidates) {
    const id = freeId(partId, ids)
    ids.push(id)
    zones.push({ x, y, width, height, base, shape, action, id, priority: 0, accepts: ['touch'],
      ...(frame === undefined ? {} : { firstFrame: frame, lastFrame: frame }) })
    notes.push({ partId, source: 'offline', locked: false })
  }
  return { zones, notes }
}
