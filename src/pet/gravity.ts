import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { Action } from '../appearance/actions'

export type Vector = [number, number]
export type Flight = { ms: number; impacts: number[]; spin: number; hard: boolean; glide: boolean }
export type Grip = { anchor: Vector; first: PointerEvent }
type Sample = Pick<PointerEvent, 'timeStamp' | 'screenX' | 'screenY'>

// The window itself moves. clientX/Y would subtract that movement twice.
export function velocity(samples: Sample[], end: Sample): Vector | undefined {
  const last = samples.at(-1)
  if (!last || end.timeStamp < last.timeStamp) return
  const recent = samples.filter(s => end.timeStamp - s.timeStamp <= 110)
  let start = recent[0]
  if (!start) {
    // A long, stationary hold can still be placed gently. Never recycle the
    // preceding throw speed after a gap in pointer delivery.
    if (Math.hypot(end.screenX - last.screenX, end.screenY - last.screenY) <= 2) return [0, 0]
    return
  }
  // Prefer the last intentional direction change. Ignore tiny last-frame
  // jitter and short intervals that would turn one pixel into a throw.
  for (let i = recent.length - 1; i > 0; i--) {
    const pivot = recent[i]!
    const elapsed = end.timeStamp - pivot.timeStamp
    const x = end.screenX - pivot.screenX, y = end.screenY - pivot.screenY
    if (elapsed < 20 || elapsed > 70) continue
    if (Math.hypot(x, y) <= 2 && elapsed >= 45) return [0, 0]
    if (Math.hypot(x, y) >= 10 && (pivot.screenX - start.screenX) * x + (pivot.screenY - start.screenY) * y < 0) {
      start = pivot
      break
    }
  }
  const dt = (end.timeStamp - start.timeStamp) / 1000
  if (dt < .008) return
  const x = (end.screenX - start.screenX) / dt
  const y = (end.screenY - start.screenY) / dt
  const speed = Math.hypot(x, y)
  if (!Number.isFinite(speed)) return
  if (speed < 650) return [0, 0]
  const limit = Math.max(1, speed / 1800)
  return [x / limit, y / limit]
}

// Keep pointer capture in the webview only on capable hosts. OS title-bar
// dragging may swallow pointerup, so it never enters this path.
export function beginGrip(host: Desktop, { anchor, first }: Grip, revision: number,
  done: (ok: boolean, confirmed: boolean, velocity?: Vector) => void, attempt?: () => void) {
  const samples: Sample[] = [first]
  const scale = window.devicePixelRatio
  let active = true
  let released = false
  let forced = false
  let tracking = false
  let moved = true
  let placed = false
  let unlocked = false
  const long = attempt && window.setTimeout(attempt, 1200)
  const limit = window.setTimeout(abort, 30_000)
  const listeners = new AbortController()
  function unlock() {
    if (unlocked) return
    unlocked = true
    return host.interaction?.(false)
  }
  function cancel() {
    if (!active) return
    active = false
    window.clearTimeout(limit)
    window.clearTimeout(long)
    listeners.abort()
    void unlock()?.catch(() => {})
  }
  function abort() {
    if (!active) return
    cancel()
    done(placed, false)
  }
  function lost(e: PointerEvent) {
    if (e.pointerId === first.pointerId) abort()
  }
  // At most one outstanding position request. The host always queries the
  // cursor itself, so late callbacks must never schedule more moves.
  async function follow() {
    if (tracking) return
    tracking = true
    try {
      while (active && !released && moved) {
        moved = false
        await host.grip!(anchor, revision)
        placed = true
      }
    } finally {
      tracking = false
    }
  }
  let pending = host.interaction!(true).then(follow).catch(abort)
  function move(e: PointerEvent) {
    if (e.pointerId !== first.pointerId || e === first) return
    if (!(e.buttons & 1)) return abort()
    forced ||= e.shiftKey || scale !== window.devicePixelRatio
    samples.push(e)
    if (samples.length > 32) samples.shift()
    moved = true
    if (placed && !tracking) pending = follow().catch(abort)
  }
  function release(e: PointerEvent) {
    if (e.pointerId !== first.pointerId || e.button !== 0 || !e.isPrimary) return
    released = true
    listeners.abort()
    window.clearTimeout(long)
    const speed = forced || e.shiftKey || scale !== window.devicePixelRatio ? undefined : velocity(samples, e)
    void pending.then(unlock).then(() => {
      if (!active) return
      cancel()
      done(placed, placed && !!speed, speed)
    }).catch(abort)
  }
  const { signal } = listeners
  window.addEventListener('pointermove', move, { signal })
  window.addEventListener('pointerup', release, { signal })
  window.addEventListener('pointercancel', lost, { signal })
  window.addEventListener('lostpointercapture', lost, { signal })
  window.addEventListener('blur', abort, { signal })
  return cancel
}

type Frame = { action: Action; message: string; flight?: Flight }

// Phase cues may only decorate this one native ticket. No local timer, impact,
// approximate landing time or delayed channel message can publish a land.
export function useFlight(identity: string) {
  const [frame, set] = useState<Frame>()
  const token = useRef(0)
  const timers = useRef<number[]>([])
  const stop = useCallback(() => {
    token.current++
    timers.current.forEach(clearTimeout)
    timers.current = []
    set(undefined)
  }, [])
  useLayoutEffect(() => stop, [identity, stop])
  function launch(toss: NonNullable<Desktop['toss']>, speed: Vector, revision: number, land: (hard: boolean) => void) {
    stop()
    const id = token.current
    let received: Flight | undefined
    const drop = !speed.some(Boolean)
    set({ action: 'dragging', message: drop ? '轻轻放下' : '起飞啦！' })
    const waiting = window.setTimeout(stop, 5000)
    timers.current.push(waiting)
    void toss(speed, revision, flight => {
      if (token.current !== id || received) return
      received = flight
      window.clearTimeout(waiting)
      // The paired receipt barrier follows the last physical frame.
      timers.current.push(window.setTimeout(stop, flight.ms + 1700))
      const air: Frame = { action: 'moving', message: drop ? '轻轻放下' : flight.glide ? '滑翔中…' : '腾空啦！', flight }
      set(air)
      for (const ms of flight.impacts) {
        timers.current.push(window.setTimeout(() => set({ action: 'touched', message: '咚！', flight }), ms))
        timers.current.push(window.setTimeout(() => set(air), ms + 100))
      }
    }).catch(() => false).then(valid => {
      if (token.current !== id) return
      stop()
      if (valid && received && !document.hidden) land(received.hard)
    })
  }
  return { frame, stop, launch }
}
