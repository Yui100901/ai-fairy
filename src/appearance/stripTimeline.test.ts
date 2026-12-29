import { describe, expect, it } from 'vitest'
import { createStripTimeline, sampleStrip } from './stripTimeline'

describe('sprite strip timeline', () => {
  const timeline = createStripTimeline(24, 20, 6)

  it('samples zero-based frames across strip boundaries', () => {
    expect(timeline.durationMs).toBe(1200)
    expect(sampleStrip(timeline, 0)).toMatchObject({ strip: 0, frame: 0, localFrame: 0, ended: false })
    expect(sampleStrip(timeline, 300)).toMatchObject({ strip: 1, frame: 6, localFrame: 0, ended: false })
    expect(sampleStrip(timeline, 1199)).toMatchObject({ strip: 3, frame: 23, localFrame: 5, ended: false })
    expect(sampleStrip(timeline, 1200)).toMatchObject({ strip: 3, frame: 23, localFrame: 5, ended: true })
  })

  it('loops from the first frame and holds the final frame for one-shot playback', () => {
    expect(sampleStrip(timeline, 1200, 'loop')).toMatchObject({ frame: 0, localFrame: 0, ended: false })
    expect(sampleStrip(timeline, 1250, 'once')).toMatchObject({ frame: 23, ended: true })
    expect(sampleStrip(timeline, 1250, 'hold')).toMatchObject({ frame: 23, ended: true })
  })

  it('rejects invalid timeline input', () => {
    expect(() => createStripTimeline(0, 20, 6)).toThrow(RangeError)
    expect(() => createStripTimeline(24, 0, 6)).toThrow(RangeError)
    expect(() => sampleStrip(timeline, -1)).toThrow(RangeError)
  })
})
