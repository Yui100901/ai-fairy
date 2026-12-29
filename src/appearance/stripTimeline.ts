/**
 * Deterministic sampling for sprite-sheet actions.
 *
 * The renderer can decode strips lazily, while this pure timeline keeps the
 * action clock independent of strip boundaries. Times are absolute within one
 * playback round and frame indices are always zero based.
 */
export interface StripTimeline {
  readonly frameCount: number
  readonly fps: number
  readonly perStrip: number
  readonly durationMs: number
  readonly stripCount: number
}

export interface StripSample {
  readonly strip: number
  readonly frame: number
  readonly localFrame: number
  readonly timeMs: number
  readonly ended: boolean
}

export function createStripTimeline(frameCount: number, fps: number, perStrip: number): StripTimeline {
  if (!Number.isInteger(frameCount) || frameCount <= 0) throw new RangeError('frameCount must be positive')
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('fps must be positive')
  if (!Number.isInteger(perStrip) || perStrip <= 0) throw new RangeError('perStrip must be positive')
  return {
    frameCount, fps, perStrip,
    durationMs: frameCount * 1000 / fps,
    stripCount: Math.ceil(frameCount / perStrip),
  }
}

/**
 * Sample a timeline at an absolute timestamp. At the exact end of a one-shot
 * action the final frame is held, making hand-off and pause deterministic.
 */
export function sampleStrip(timeline: StripTimeline, timestampMs: number, mode: 'once' | 'loop' | 'hold' = 'once'): StripSample {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) throw new RangeError('timestamp must be non-negative')
  const duration = timeline.durationMs
  const ended = mode !== 'loop' && timestampMs >= duration
  const timeMs = mode === 'loop' ? (timestampMs % duration) : Math.min(timestampMs, Math.max(0, duration - Number.EPSILON))
  const frame = Math.min(timeline.frameCount - 1, Math.floor(timeMs * timeline.fps / 1000))
  return {
    strip: Math.floor(frame / timeline.perStrip),
    frame,
    localFrame: frame % timeline.perStrip,
    timeMs,
    ended,
  }
}
