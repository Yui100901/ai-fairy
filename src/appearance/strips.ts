import { sampleFrame, stripRange } from './atomic'
import { frameAt, type Track } from './duetClock'
import { demoElapsed, type DemoTime } from './demoTime'
import { readPng } from './png'
import type { Candidate } from './pack'

interface Strip {
  bitmap: ImageBitmap
  frames: number
}

export async function readStrip(packId: string, asset: Candidate, index: number, current: () => boolean, catalogRevision?: number) {
  if (!current() || !Number.isInteger(index) || index < 0 || index * asset.perStrip >= asset.frameCount) return
  const frames = Math.min(asset.perStrip, asset.frameCount - index * asset.perStrip)
  const bitmap = await readPng(packId, asset.assetId, catalogRevision, current, { index, frames })
  if (bitmap) {
    if (current()) return { bitmap, frames }
    bitmap.close()
  }
}

// Buffer only the active strip and the next one. A late decode owns its own
// bitmap until it can hand it over to the current player or close it.
export function playStrips(packId: string, asset: Candidate,
  paint: (bitmap: ImageBitmap, frames: number, frame: number, absolute: number) => void,
  fallback: () => void, track?: Track, finished?: () => void, demo?: DemoTime, catalogRevision?: number,
  opening?: () => ImageBitmap | undefined) {
  const { frameCount, fps, perStrip } = asset
  const count = Math.ceil(frameCount / perStrip)
  const interval = 1000 / fps
  let disposed = false
  let timer: number | undefined
  let current: Strip | undefined
  let next: Promise<Strip | undefined> | undefined
  let index = 0
  let local = 0
  let deadline = 0

  async function load(index: number): Promise<Strip | undefined> {
    try {
      const bitmap = opening?.()
      if (bitmap) return { bitmap, frames: Math.min(perStrip, frameCount - index * perStrip) }
      return await readStrip(packId, asset, index, () => !disposed, catalogRevision)
    } catch { /* The caller will render this asset's approved first frame. */ }
  }

  function stop() {
    if (disposed) return
    disposed = true
    window.clearTimeout(timer)
    current?.bitmap.close()
    void next?.then(strip => strip?.bitmap.close())
    current = next = undefined
  }

  async function tick() {
    if (disposed) return
    try {
      if (!current || local === current.frames) {
        local = 0
        if (next) {
          const loaded = await next
          if (disposed) return
          next = undefined
          if (!loaded) throw new Error()
          if (!current) {
            deadline = performance.now()
            if (count > 1) next = load(1)
          } else {
            index = (index + 1) % count
            if (count === 2) next = Promise.resolve(current)
            else {
              current.bitmap.close()
              next = load((index + 1) % count)
            }
          }
          current = loaded
        }
      }
      if (!current) throw new Error()
      paint(current.bitmap, current.frames, local, index * perStrip + local)
      local++
      if (disposed) return
      deadline = Math.max(performance.now() + 1, deadline + interval)
      timer = window.setTimeout(tick, Math.max(0, deadline - performance.now()))
    } catch {
      if (disposed) return
      stop()
      fallback()
    }
  }
  // A scrubbed or cropped strip loads the requested shard directly. Prepare
  // on the offscreen bitmap and only commit while this generation owns it.
  let last = -1
  let unregister: (() => void) | undefined
  function unavailable(): undefined {
    if (disposed) return
    stop()
    unregister?.()
    fallback()
  }
  async function prepare(frame: number) {
    if (disposed || last === frame) return
    if (!Number.isInteger(frame) || frame < 0 || frame >= frameCount) return unavailable()
    const requested = Math.floor(frame / perStrip)
    if (requested !== index || !current) {
      const loaded = await load(requested)
      if (disposed) { loaded?.bitmap.close(); return }
      if (!loaded) return unavailable()
      current?.bitmap.close()
      current = loaded
      index = requested
    }
    return () => {
      if (!disposed && current && requested === index) {
        try {
          paint(current.bitmap, current.frames, frame % perStrip, frame)
          last = frame
        } catch { unavailable() }
      }
    }
  }
  if (track) {
    unregister = track.clock.register(prepare, track.cut)
    return () => { unregister?.(); stop() }
  }
  if (demo) {
    // Use the current beat's origin, even after decoding or a direction
    // change. No per-frame broadcasts or catch-up queue in other windows.
    const draw = async () => {
      if (disposed) return
      const elapsed = demoElapsed(demo)
      const frame = demo.cut ? frameAt(demo.cut, elapsed * 1000 / demo.durationMs) : sampleFrame(asset, elapsed, demo)
      const commit = await prepare(frame)
      if (disposed) return
      commit?.()
      if (!disposed && !demo.paused && elapsed < demo.durationMs - .001) {
        timer = window.setTimeout(draw, Math.min(40, interval))
      }
    }
    void draw().catch(unavailable)
    return stop
  }
  if (asset.cut) {
    const { start, end } = stripRange(asset)
    let origin: number | undefined
    const draw = async () => {
      if (disposed) return
      const elapsed = origin === undefined ? 0 : performance.now() - origin
      const frame = sampleFrame(asset, elapsed)
      const commit = await prepare(frame)
      if (disposed) return
      origin ??= performance.now()
      // A slow decoder can span several frames. Recompute instead of queuing
      // old frames, and never render a neighbouring cut.
      const now = performance.now() - origin
      if (sampleFrame(asset, now) === frame) commit?.()
      else { timer = window.setTimeout(draw, 1); return }
      if (disposed) return
      if (asset.cut?.mode !== 'loop' && now >= end - start - interval - 1e-8) {
        timer = window.setTimeout(() => {
          if (disposed) return
          stop()
          finished?.()
        }, Math.max(0, Math.ceil(end - start - now)))
        return
      }
      const nextFrame = (Math.floor(now / interval + 1e-8) + 1) * interval
      timer = window.setTimeout(draw, Math.max(1, Math.ceil(nextFrame - now)))
    }
    void draw().catch(unavailable)
    return stop
  }
  next = load(0)
  void tick()
  return stop
}
