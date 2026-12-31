import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { getFrame } from '../appearance/frame'
import type { Cue } from './scene'

export function visibleFrame(element?: HTMLElement | null) {
  const canvas = element?.querySelector<HTMLCanvasElement>('[data-member="0"] canvas')
  const current = canvas && getFrame(canvas)
  // A temporary poster has no actor silhouette and must not acknowledge a cue.
  // A confirmed static fallback is published again with placeholder cleared.
  if (current?.placeholder) return
  const r = current?.rect
  return r && r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
    r.x + r.width <= 1 && r.y + r.height <= 1 ? current : undefined
}

export interface ClockedCue { cue: Cue | null; now: number; received: number }
interface Stamp { interaction: number; segment: number; start: number; at: number }
function same(stamp: Stamp, cue: Cue) {
  return stamp.interaction === cue.interaction && stamp.segment === cue.segment && stamp.start === cue.start
}

// A parent layout effect runs after RenderSurface has invalidated the previous
// clip. An unchanged pose can already have a frame. Otherwise wait for the
// renderer itself, not an arbitrary timeout or the next geometry poll.
export function useFirstFrame(root: RefObject<HTMLElement | null>, reply?: ClockedCue) {
  const seen = useRef<{ stamp: Stamp; sent: boolean }>(undefined)
  useLayoutEffect(() => {
    const element = root.current
    const cue = reply?.cue
    if (!reply || !cue || cue.start === null || !element) {
      seen.current = undefined
      return
    }
    if (seen.current && same(seen.current.stamp, cue)) return
    seen.current = undefined
    const { interaction, segment, start, duration } = cue
    const { now, received } = reply
    function observe() {
      if (document.hidden || !visibleFrame(element)) return
      const at = now + Math.max(0, Math.round(performance.now() - received))
      if (at < start || at >= start + duration) return
      seen.current = { stamp: { interaction, segment, start, at }, sent: false }
      element?.removeEventListener('fairy-frame-ready', observe)
    }
    element.addEventListener('fairy-frame-ready', observe)
    observe()
    return () => element.removeEventListener('fairy-frame-ready', observe)
  }, [reply, root])

  return useCallback((cue?: Cue | null) => {
    const current = seen.current
    if (!cue || !current || current.sent || !same(current.stamp, cue)) return
    current.sent = true
    return current.stamp
  }, [])
}
