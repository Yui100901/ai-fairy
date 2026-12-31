import { validHotspots, type Hotspot } from '../../appearance/hotspots'
import type { VisionCandidate, VisionFrame } from '../vision/client'
import type { InstalledDraft } from './installedDraft'
import { partById } from './parts'
import { capacity, freeId, inFrame, noteFor } from './zoneDraft'

// This editor-only flag distinguishes a still from a strip cut at frame 0.
// Vision sampling serializes only action, frame and view from the source.
export type InstalledFrame = VisionFrame & { frameScoped?: boolean }
export type RuleSuggestion = VisionCandidate & {
  zoneId: string
  suggestion: NonNullable<VisionCandidate['suggestion']>
}

function sameArea(a: Hotspot, b: VisionCandidate) {
  return a.shape === b.shape && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

// Only PartVision.onApply supplies accepted rows. Retain every existing
// annotation (locked or not), and never install a suggested rule or line.
export function adoptVision(draft: InstalledDraft, accepted: readonly VisionCandidate[], frames: readonly InstalledFrame[],
  spatialIds: readonly string[] = []) {
  const zones = [...draft.zones], parts = { ...draft.parts }
  const notes = zones.map((z, i) => draft.notes[i] ?? noteFor(z, undefined, parts))
  const used = [...zones.map(z => z.id), ...Object.keys(parts), ...spatialIds]
  const suggestions: RuleSuggestion[] = []
  for (const item of accepted) {
    if (zones.length >= capacity || Object.keys(parts).length >= capacity) break
    const { action, frame, view, partId, base, shape, x, y, width, height } = item
    if (view !== 'flat' || !Number.isInteger(frame) || frame < 0 || frame > 4095 ||
      partById(partId)?.base !== base || !Number.isFinite(item.confidence) ||
      item.confidence < 0 || item.confidence > 1) continue
    const source = frames.find(f => f.view === view && f.action === action && f.frame === frame)
    if (!source) continue
    // A frame with no explicit scope must never extend a suggestion to
    // unreviewed poses. The installed canvas supplies the exact media kind.
    const scoped = source.frameScoped ?? true
    if (!scoped && frame !== 0) continue
    if (zones.some((z, i) => inFrame(z, action, frame) &&
      (noteFor(z, notes[i], parts).partId === partId || sameArea(z, item)))) continue
    const id = freeId(partId, used)
    const zone: Hotspot = { id, action, base, shape, x, y, width, height, priority: 0, accepts: ['touch'],
      ...(scoped && { firstFrame: frame, lastFrame: frame }) }
    if (!validHotspots([zone])) continue
    used.push(id)
    zones.push(zone)
    parts[id] = partId
    notes.push({ partId, source: 'ai', locked: false })
    if (item.suggestion) suggestions.push({ ...item, zoneId: id, suggestion: { ...item.suggestion } })
  }
  const applied = zones.length - draft.zones.length
  return { draft: applied ? { zones, notes, parts } : draft, applied, skipped: accepted.length - applied, suggestions }
}
