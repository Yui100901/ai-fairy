import { expect, it } from 'vitest'
import type { Hotspot } from '../../appearance/hotspots'
import type { SpatialZone } from '../../appearance/spatial'
import type { Pack } from '../../wardrobe/Preview'
import { changeSheet, draftError, sheet, updateFlat, updateSpatial, updateTable, type History } from './designDraft'

const zone: Hotspot = { id: 'left', action: 'core:idle', base: 'head', priority: 4, accepts: ['touch'],
  x: .1, y: .1, width: .3, height: .3, shape: 'rect' }
const ear: SpatialZone = { id: 'ear', partId: 'ear-left', target: 'node:LeftEar', priority: 80,
  base: 'head', accepts: ['touch'] }
const pack: Pack = {
  packId: 'sample', displayName: '立绘', attribution: '', actions: ['idle'], counts: { idle: 1 },
  kinds: ['still'], hasAudio: false, hasPoster: false, bytes: 256, warnings: [], regions: [],
  hotspots: [zone], interactions: { zones: { left: 'ear-left' }, spatial: [ear] },
}

it('keeps author geometry implicit after editing rules and preserves intentionally empty replacements', () => {
  const start = sheet(pack, null)
  const next = updateTable(start, pack.packId, { rules: [{ id: 'mute', gesture: 'tap', partId: 'ear-left', disabled: true }] })
  expect(next.design?.hotspots).toBeUndefined()
  expect(next.design?.replaceSpatial).toBeUndefined()
  expect(sheet(pack, next.design).flat.notes).toEqual([{ partId: 'ear-left', source: 'author', locked: false }])
  const cleared = updateFlat(updateSpatial(next, pack.packId, []), pack.packId, { zones: [], notes: [], parts: {} })
  const read = sheet(pack, JSON.parse(JSON.stringify(cleared.design)))
  expect(read.flat.zones).toEqual([])
  expect(read.flat.parts).toEqual({})
  expect(read.spatial).toEqual([])
  expect(read.design?.interactions.rules).toEqual(next.design?.interactions.rules)
  expect(pack.hotspots).toEqual([zone])
  expect(pack.interactions?.spatial).toEqual([ear])
})

it('round-trips offline and 3D locks independently, removing only deleted notes', () => {
  const first = sheet(pack, null)
  const marked = updateSpatial(first, pack.packId, [ear], ear.id, { locked: true })
  const changed = updateFlat(marked, pack.packId, { ...marked.flat, notes: [
    { partId: 'ear-left', source: 'offline', locked: true },
  ] })
  const read = sheet(pack, changed.design)
  expect(read.design?.notes).toEqual({ ear: { source: 'author', locked: true }, left: { source: 'offline', locked: true } })
  expect(read.flat.notes[0]).toMatchObject({ locked: true, source: 'offline' })
  expect(updateSpatial(read, pack.packId, []).design?.notes).toEqual({ left: { source: 'offline', locked: true } })
  expect(updateFlat(read, pack.packId, { zones: [], parts: {}, notes: [] }).design?.notes)
    .toEqual({ ear: { source: 'author', locked: true } })
})

it('blocks duplicate IDs between dimensions, invalid geometry and malformed frame ranges before trial or save', () => {
  const start = sheet(pack, null)
  for (const change of [{ id: 'ear' }, { width: 2 }, { firstFrame: 3, lastFrame: 2 }, { id: '' }]) {
    const edited = updateFlat(start, pack.packId, { ...start.flat, zones: [{ ...zone, ...change }] })
    expect(draftError(edited)).toBeTruthy()
  }
  expect(draftError(start)).toBeUndefined()
})

it('keeps at most 40 undo points, invalidates redo on a branch and retires late work on every change', () => {
  const original = sheet(pack, null)
  let h: History = { past: [], present: original, future: [], version: 0 }
  for (let i = 1; i <= 45; i++) h = changeSheet(h, updateTable(original, pack.packId, {}))
  expect(h.past).toHaveLength(40)
  const tip = h.present
  const undone = changeSheet(h, 'undo')
  expect(changeSheet(undone, 'redo').present).toBe(tip)
  const reset = changeSheet(undone, original)
  expect(changeSheet(reset, 'redo')).toBe(reset)
  expect(reset.version).toBe(47)
  expect(reset.present).toBe(original)
})
