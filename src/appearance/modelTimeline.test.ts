import { describe, expect, it } from 'vitest'
import { createModelClipTiming, projectClipMarker, sampleModelClip } from './modelTimeline'

describe('GLB/VRM clip timing', () => {
  const clip = createModelClipTiming([{ name: 'wave', duration: 0.9 }])[0]!

  it('samples source clips with deterministic end and loop semantics', () => {
    expect(clip).toMatchObject({ index: 0, name: 'wave', durationMs: 900 })
    expect(sampleModelClip(clip, 450)).toEqual({ index: 0, timeMs: 450, ended: false })
    expect(sampleModelClip(clip, 900)).toEqual({ index: 0, timeMs: 900, ended: true })
    expect(sampleModelClip(clip, 1200, 'loop')).toEqual({ index: 0, timeMs: 300, ended: false })
  })

  it('projects a source marker into the planned track', () => {
    expect(projectClipMarker(450, 900, 800, 800)).toBe(1200)
    expect(projectClipMarker(0, 900, 800, 800)).toBe(800)
    expect(projectClipMarker(1000, 900, 800, 800)).toBe(1600)
  })

  it('keeps empty and duplicate display names by index, including static clips', () => {
    const slots = createModelClipTiming([{ name: '', duration: 0 }, { name: '', duration: 1 }])
    expect(slots.map(s => s.index)).toEqual([0, 1])
    expect(sampleModelClip(slots[0]!, 500, 'loop')).toEqual({ index: 0, timeMs: 0, ended: true })
    expect(sampleModelClip(slots[1]!, 500)).toEqual({ index: 1, timeMs: 500, ended: false })
    expect(createModelClipTiming(Array(128).fill({ name: 'same', duration: 1 }))).toHaveLength(128)
  })

  it('rejects malformed clips and intervals', () => {
    expect(() => createModelClipTiming(Array(129).fill({ name: '', duration: 1 }))).toThrow(RangeError)
    expect(() => createModelClipTiming([{ name: '', duration: Number.MAX_VALUE }])).toThrow(RangeError)
    expect(() => createModelClipTiming([{ name: 'bad', duration: -1 }])).toThrow(RangeError)
    expect(() => projectClipMarker(1, 0, 0, 1)).toThrow(RangeError)
  })
})
