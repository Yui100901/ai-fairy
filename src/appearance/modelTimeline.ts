/**
 * Pure timing helpers for GLB/VRM animation clips.
 *
 * Native inspection owns clip names and durations; the renderer only receives
 * this normalized timing data. Keeping sampling pure lets 2D/3D stages share
 * the same virtual clock without loading a model or touching WebGL.
 */
export interface ModelClipTiming {
  readonly index: number
  readonly name: string
  readonly durationMs: number
}

export interface ModelClipSample {
  readonly index: number
  readonly timeMs: number
  readonly ended: boolean
}

export function createModelClipTiming(animations: readonly { name: string; duration: number }[]): ModelClipTiming[] {
  return animations.map((clip, index) => {
    if (!clip.name || !Number.isFinite(clip.duration) || clip.duration < 0) {
      throw new RangeError('invalid model clip')
    }
    return { index, name: clip.name, durationMs: clip.duration * 1000 }
  })
}

export function sampleModelClip(clip: ModelClipTiming, timestampMs: number, mode: 'once' | 'loop' | 'hold' = 'once'): ModelClipSample {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) throw new RangeError('timestamp must be non-negative')
  const duration = clip.durationMs
  if (duration === 0) return { index: clip.index, timeMs: 0, ended: true }
  const ended = mode !== 'loop' && timestampMs >= duration
  return {
    index: clip.index,
    timeMs: mode === 'loop' ? timestampMs % duration : Math.min(timestampMs, duration),
    ended,
  }
}

/** Map an inspected clip marker into a planned track interval. */
export function projectClipMarker(sourceMarkerMs: number, sourceDurationMs: number, targetStartMs: number, targetDurationMs: number) {
  if (![sourceMarkerMs, sourceDurationMs, targetStartMs, targetDurationMs].every(Number.isFinite)
    || sourceDurationMs <= 0 || targetDurationMs < 0) throw new RangeError('invalid marker interval')
  const ratio = Math.min(1, Math.max(0, sourceMarkerMs / sourceDurationMs))
  return targetStartMs + ratio * targetDurationMs
}
