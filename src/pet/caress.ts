import { useLayoutEffect, useState, type PointerEvent } from 'react'
import { touchPoint, type Zone } from './gesture'

type Point = { x: number; y: number; width: number; zone: Zone }
type Path = { from: Point; turn: Point; start: number }

// Keep only the origin and the farthest point of this stroke. A projection
// back along the outward leg excludes a one-way sweep or sideways jitter.
export function strokes() {
  let path: Path | undefined
  let next = 0
  let expiry: number | undefined
  function reset() {
    path = undefined
    window.clearTimeout(expiry)
    expiry = undefined
  }
  function feed(point: Point | null, now: number) {
    if (!point || now < next) return reset()
    if (!path || path.from.zone !== point.zone || path.from.width !== point.width ||
        now < path.start || now - path.start > 1200) {
      reset()
      expiry = window.setTimeout(reset, 1200)
      path = { from: point, turn: point, start: now }
      return
    }
    const { from, turn } = path
    const dx = turn.x - from.x, dy = turn.y - from.y
    const distance = Math.hypot(dx, dy)
    const leg = Math.max(5, Math.min(24, from.width * .045))
    if (distance >= leg && (dx * (turn.x - point.x) + dy * (turn.y - point.y)) >= distance * leg) {
      reset()
      next = now + 1600
      return point.zone === 'head' ? 'pat' : 'tickle'
    }
    if (Math.hypot(point.x - from.x, point.y - from.y) > distance) path.turn = point
  }
  return { feed, reset }
}

export function useCaress(enabled: boolean, revision: string) {
  const [tracker] = useState(strokes)
  useLayoutEffect(() => {
    tracker.reset()
    if (!enabled) return
    window.addEventListener('blur', tracker.reset)
    return () => {
      tracker.reset()
      window.removeEventListener('blur', tracker.reset)
    }
  }, [enabled, revision, tracker])
  function move(event: PointerEvent<HTMLButtonElement>) {
    if (!enabled || document.hidden || !event.isPrimary || event.buttons || event.pointerType !== 'mouse')
      return tracker.reset()
    const canvas = event.currentTarget.querySelector('canvas')
    const point = canvas && touchPoint(canvas, event.clientX, event.clientY)
    return tracker.feed(point, performance.now())
  }
  return { reset: tracker.reset, move }
}
