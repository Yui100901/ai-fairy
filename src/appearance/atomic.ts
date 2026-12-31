import { modelRange, type ModelCut, type ModelInfo, type ModelSample } from './model3d'
import { sampleModelClip } from './modelTimeline'
import { hitThreshold, type RenderFrame } from './frame'
import type { Candidate, Plan } from './pack'
import { createStripTimeline, sampleStrip } from './stripTimeline'

export interface Contact {
  id: string
  /** Absolute milliseconds in the original asset, before trimming. */
  atMs: number
  x?: number
  y?: number
  node?: string
  bone?: string
}
export interface Cut {
  firstFrame?: number
  lastFrame?: number
  inMs?: number
  outMs?: number
  mode: 'once' | 'loop' | 'hold'
  markers: Contact[]
}

export interface Anchor { id: string; atMs: number }
export interface Timing { durationMs: number; markers: readonly Anchor[] }
export interface TimeRange { start: number; end: number }

// Map an absolute position within the actor's step to the source interval.
// Only a pair of matching, ordered markers can change speed. The implicit
// endpoints keep the leading/trailing motion intact when a marker moves.
export function sampleTime(range: TimeRange, cut: Cut, elapsed: number, timing?: Timing) {
  const { start, end } = range
  const duration = timing?.durationMs ?? end - start
  if (!Number.isFinite(start + end + elapsed + duration) || start < 0 || start >= end || duration <= 0) {
    throw new Error('动作裁剪区间无效')
  }
  const ms = cut.mode === 'loop' ? Math.max(0, elapsed) % duration : Math.max(0, Math.min(duration, elapsed))
  let left = 0, source = start
  let result: number | undefined
  let first = true
  for (const marker of timing?.markers ?? []) {
    const matches = cut.markers.filter(m => m.id === marker.id)
    const sample = matches[0]?.atMs
    if (matches.length !== 1 || sample === undefined || !Number.isFinite(sample + marker.atMs)
      || marker.atMs < 0 || marker.atMs >= duration || sample < start || sample >= end) {
      throw new Error('缺少可定位的动作标记')
    }
    const origin = first && marker.atMs === 0 && sample === start
    first = false
    if (origin) continue
    if (marker.atMs <= left || sample <= source) throw new Error('动作标记顺序无效')
    if (ms <= marker.atMs) result ??= source + (sample - source) * (ms - left) / (marker.atMs - left)
    left = marker.atMs
    source = sample
  }
  return result ?? source + (end - source) * (ms - left) / (duration - left)
}

export function sampleModel(model: ModelInfo, clip: ModelCut, sample: ModelSample) {
  const range = modelRange(model, clip)
  if (!range) throw Error('模型片段已更换或裁剪超出范围。')
  if (sample.timing) return sampleTime(range, clip.cut, sample.elapsedMs, sample.timing)
  // The standalone player has no director's markers. Its timeline is local
  // to this cut; the mixer always receives the original clip's absolute time.
  const source = model.animations[clip.index]!
  const timeline = { index: clip.index, name: source.name, durationMs: range.end - range.start }
  return range.start + sampleModelClip(timeline, Math.max(0, sample.elapsedMs), clip.cut.mode).timeMs
}

export function stripRange(asset: Candidate) {
  const first = asset.cut?.firstFrame ?? 0
  const last = asset.cut?.lastFrame ?? asset.frameCount - 1
  if (asset.kind !== 'strip' || !Number.isInteger(first) || !Number.isInteger(last)
    || first < 0 || last < first || last >= asset.frameCount || !(asset.fps >= 1 && asset.fps <= 60)) {
    throw new Error('精灵图帧范围无效')
  }
  return { first, last, start: first * 1000 / asset.fps, end: (last + 1) * 1000 / asset.fps }
}

const whole: Cut = { mode: 'loop', markers: [] }
export function sampleFrame(asset: Candidate, elapsedMs: number, timing?: Timing) {
  const range = stripRange(asset)
  const time = sampleTime(range, asset.cut ?? whole, elapsedMs, timing)
  const timeline = createStripTimeline(asset.frameCount, asset.fps, asset.perStrip)
  // Absolute sheet time includes the cut offset. Round off sub-nanosecond
  // conversion noise at boundaries such as frame 29 at 29.97 fps.
  const { frame } = sampleStrip(timeline, time + 1e-8, 'hold')
  return Math.min(range.last, Math.max(range.first, frame))
}

type Bounds = RenderFrame['rect']

// Markers use the visible content box, independent of letterboxing or padding.
export function contentBounds(frame: RenderFrame): Bounds | undefined {
  const mask = frame.mask?.()
  if (!mask) return
  const { width, height, data } = mask
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((data[4 * (y * width + x) + 3] ?? 0) < hitThreshold) continue
      left = Math.min(x, left)
      right = Math.max(x, right)
      top = Math.min(y, top)
      bottom = Math.max(y, bottom)
    }
  }
  if (right < left || bottom < top) return
  return { x: left / width, y: top / height, width: (right + 1 - left) / width, height: (bottom + 1 - top) / height }
}

export function singleFrameStrip(asset: Candidate) {
  return asset.kind === 'strip' && (asset.cut?.firstFrame ?? 0) === (asset.cut?.lastFrame ?? asset.frameCount - 1)
}

// Spatial projection needs one valid image. Timing a handoff additionally
// requires motion within the chosen cut, checked in exactStrip below.
export function projectContact(asset: Candidate, id: string, bounds: Bounds, mirrored = false) {
  if (asset.kind !== 'strip' || asset.frameCount < 1 || !asset.cut) return
  const matches = asset.cut.markers.filter(m => m.id === id)
  if (matches.length !== 1) return
  const { x, y, atMs } = matches[0]!
  const { start, end } = stripRange(asset)
  if (!(atMs >= start && atMs < end)
    || x === undefined || y === undefined || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)
    || !(bounds.width > 0 && bounds.height > 0)) return
  const px = bounds.x + x * bounds.width
  return { x: mirrored ? 1 - px : px, y: bounds.y + y * bounds.height }
}

// An idle fallback, poster, video or static frame cannot satisfy a strict cue.
export function exactStrip(plan: Plan, asset: Candidate, markerId: string) {
  return !!plan.requestedAction && plan.requestedAction === plan.resolvedAction
    && plan.candidates.includes(asset) && !singleFrameStrip(asset)
    && !!projectContact(asset, markerId, { x: 0, y: 0, width: 1, height: 1 })
}
