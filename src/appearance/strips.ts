import type { Track } from './duetClock'
import { invoke } from '@tauri-apps/api/core'
import { decode, type Candidate } from './pack'

interface Strip {
  bitmap: ImageBitmap
  frames: number
}

// Buffer only the active strip and the next one. A late decode owns its own
// bitmap until it can hand it over to the current player or close it.
export function playStrips(packId: string, asset: Candidate,
  paint: (bitmap: ImageBitmap, frames: number, frame: number) => void,
  fallback: () => void, track?: Track) {
  const { assetId, frameCount, fps, perStrip } = asset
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
      const { png, frames } = await invoke<{ png: string; frames: number }>(
        'read_pack_strip', { packId, assetId, index })
      if (disposed || !png || frames !== Math.min(perStrip, frameCount - index * perStrip)) return
      const bitmap = await decode(png)
      if (!disposed) return { bitmap, frames }
      bitmap.close()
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
      paint(current.bitmap, current.frames, local++)
      if (disposed) return
      deadline = Math.max(performance.now() + 1, deadline + interval)
      timer = window.setTimeout(tick, Math.max(0, deadline - performance.now()))
    } catch {
      if (disposed) return
      stop()
      fallback()
    }
  }
  if (track) {
    // A scrubbed strip has no independent timer or speculative lookahead.
    // The shared clock never asks for two decodes on this track at once.
    let last = -1
    const unregister = track.clock.register(async frame => {
      if (disposed || last === frame) return
      const requested = Math.floor(frame / perStrip)
      if (requested !== index || !current) {
        const loaded = await load(requested)
        if (disposed) return
        if (!loaded) {
          stop()
          unregister()
          fallback()
          return
        }
        current?.bitmap.close()
        current = loaded
        index = requested
      }
      return () => {
        if (!disposed && current) {
          try {
            paint(current.bitmap, current.frames, frame % perStrip)
            last = frame
          } catch {
            stop()
            unregister()
            fallback()
          }
        }
      }
    }, track.cut)
    return () => { unregister(); stop() }
  }
  next = load(0)
  void tick()
  return stop
}
