import { expect, it, vi } from 'vitest'
import { validHotspots, type Hotspot } from '../../appearance/hotspots'
import type { VisionCandidate } from '../vision/client'
import type { InstalledDraft } from './installedDraft'
import { adoptVision, type InstalledFrame } from './installedVision'

const idle = 'core:idle', nod = 'moon:nod'
function frame(action: string, frame: number, frameScoped = true): InstalledFrame {
  return { action, frame, frameScoped, view: 'flat', capture: vi.fn() }
}
const source = [frame(idle, 0, false), frame(nod, 0), frame(nod, 1), frame(nod, 3)]
const ear: VisionCandidate = {
  action: idle, frame: 0, view: 'flat', partId: 'ear-left', base: 'head', shape: 'ellipse',
  x: .7, y: .1, width: .12, height: .2, confidence: .83, uncertain: false,
  suggestion: { action: 'happy', emotion: 'joy', line: '听到啦！' },
}
const existing: Hotspot = {
  id: 'rim', action: nod, base: 'head', shape: 'rect', priority: 48, accepts: ['touch', 'grip'],
  x: .6, y: .1, width: .15, height: .2, firstFrame: 0, lastFrame: 1,
}
function blank(): InstalledDraft { return { zones: [], notes: [], parts: {} } }

it('appends only approved geometry, keeping still and strip frame zero distinct and returning opted-in suggestions', () => {
  const draft = blank()
  const selected = [ear, { ...ear, action: nod, suggestion: undefined }]
  const result = adoptVision(draft, selected, source, ['ear-left', 'ear-left-2'])
  expect(result).toMatchObject({ applied: 2, skipped: 0, suggestions: [ear] })
  expect(result.draft.parts).toEqual({ 'ear-left-3': 'ear-left', 'ear-left-4': 'ear-left' })
  expect(result.draft.notes).toEqual(Array(2).fill({ partId: 'ear-left', source: 'ai', locked: false }))
  expect(result.draft.zones[0]).toMatchObject({ action: idle, priority: 0, accepts: ['touch'], x: ear.x, width: ear.width })
  expect(result.draft.zones[0]).not.toHaveProperty('firstFrame')
  expect(result.draft.zones[1]).toMatchObject({ action: nod, firstFrame: 0, lastFrame: 0 })
  expect(validHotspots(result.draft.zones)).toBe(true)
  expect(draft).toEqual(blank())
  for (const frame of source) expect(frame.capture).not.toHaveBeenCalled()
  const replay = adoptVision(result.draft, selected, source)
  expect(replay).toMatchObject({ applied: 0, skipped: 2, suggestions: [] })
  expect(replay.draft).toBe(result.draft)
})

it.each([true, false])('preserves an authored annotation (locked %s) and checks overlaps per action and frame', locked => {
  const draft: InstalledDraft = {
    zones: [existing], parts: { rim: 'ear-left' }, notes: [{ source: 'author', locked }],
  }
  const before = structuredClone(draft)
  const otherPose = { ...ear, action: nod, frame: 3 }
  const result = adoptVision(draft, [
    { ...ear, action: nod, frame: 0 }, { ...ear, action: nod, frame: 1 }, otherPose,
    { ...otherPose, x: .1 }, ear, { ...ear, partId: 'ear-right' },
  ], source)
  expect(result).toMatchObject({ applied: 2, skipped: 4, suggestions: [otherPose, ear] })
  expect(result.draft.zones[0]).toBe(existing)
  expect(result.draft.notes[0]).toBe(draft.notes[0])
  expect(result.draft.zones[1]).toMatchObject({ action: nod, firstFrame: 3, lastFrame: 3 })
  expect(result.draft.zones[2]).toMatchObject({ action: idle })
  expect(result.draft.parts.rim).toBe('ear-left')
  expect(draft).toEqual(before)
})

it('retains an unscoped lock from manual notes and allows distinct nested parts at minimum priority', () => {
  const draft: InstalledDraft = { zones: [{ ...existing, firstFrame: undefined, lastFrame: undefined }],
    notes: [{ locked: true, source: 'manual', partId: ear.partId }], parts: {} }
  const nested = { ...ear, partId: 'crown', action: nod, frame: 1, x: .65, width: .04, uncertain: true, confidence: .46 }
  const result = adoptVision(draft, [{ ...ear, action: nod, frame: 3 }, nested], source)
  expect(result).toMatchObject({ applied: 1, skipped: 1, suggestions: [nested] })
  expect(result.draft.zones.map(z => z.priority)).toEqual([48, 0])
  expect(result.draft.notes[0]).toBe(draft.notes[0])
})

it('rejects stale, off-frame, spatial and malformed rows without invoking a capture or queuing a suggestion', () => {
  const draft = blank()
  const bad: Partial<VisionCandidate>[] = [
    { action: 'gone:pose' }, { action: nod, frame: 2 }, { frame: 1.5 }, { view: 'front' },
    { x: NaN }, { width: -.1 }, { height: 1.3 }, { partId: '__proto__' }, { base: 'body' }, { confidence: Infinity },
  ]
  const result = adoptVision(draft, bad.map(patch => ({ ...ear, ...patch })), source)
  expect(result).toEqual({ draft, applied: 0, skipped: bad.length, suggestions: [] })
  expect(adoptVision(draft, [ear], [])).toEqual({ draft, applied: 0, skipped: 1, suggestions: [] })
})

it('stops at the per-package 2D limit without charging spatial IDs against it', () => {
  const draft: InstalledDraft = { zones: Array.from({ length: 63 }, (_, i) => ({ ...existing, id: 'z-' + i })),
    parts: {}, notes: [] }
  const result = adoptVision(draft, [ear, { ...ear, action: nod, frame: 3 }], source, ['shoulder', 'rim'])
  expect(result).toMatchObject({ applied: 1, skipped: 1, suggestions: [ear] })
  expect(result.draft.zones).toHaveLength(64)
  expect(result.draft.notes).toHaveLength(64)
  expect(validHotspots(result.draft.zones)).toBe(true)
  expect(adoptVision(result.draft, [{ ...ear, action: nod, frame: 3 }], source).draft).toBe(result.draft)
})
