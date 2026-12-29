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

  it('rejects malformed clips and intervals', () => {
    expect(() => createModelClipTiming([{ name: '', duration: 1 }])).toThrow(RangeError)
    expect(() => createModelClipTiming([{ name: 'bad', duration: -1 }])).toThrow(RangeError)
    expect(() => projectClipMarker(1, 0, 0, 1)).toThrow(RangeError)
  })
})
