import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { EdgeReply } from './dock'
import type { WallHit } from '../social/physics'
import type { Desktop } from '../desktop'
import type { Action } from '../appearance/actions'
import { interactionFor } from '../appearance/interactions'
import { releaseSample } from './drag'
import { dragTrace } from './dragTrace'

export type Vector = [number, number]
export type ReleaseGrant = { schema: 1; requestId: number; revision: number; fast: boolean }
type SideFinish = { status: 'entered'; requestId: number; edge: EdgeReply }
  | { status: 'stopped'; right: boolean; reason?: string | null }
  | { status: 'blocked' }
export type TossFinish = SideFinish | { status: 'landed' | 'caught' | 'cancelled' }
export type Flight = {
  walls?: WallHit[]
  ms: number; impacts: number[]; spin: number; hard: boolean; glide: boolean
  progress?: { falling: boolean; hits: number; step: number; quota?: boolean }
}
export type Grip = { anchor: Vector; first: PointerEvent }
type Sample = Pick<PointerEvent, 'timeStamp' | 'screenX' | 'screenY'>
const minVelocityMs = 8

// Below the velocity threshold only an unchanged screen point is usable.
// A reversal, jitter or a missing sample must not manufacture a gentle drop.
function isShortStationaryRelease(samples: Sample[], end: Sample) {
  const elapsed = end.timeStamp - samples[0]!.timeStamp
  return elapsed >= 0 && elapsed < minVelocityMs && Number.isFinite(end.screenX) && Number.isFinite(end.screenY) &&
    samples.every((s, i) => s.screenX === end.screenX && s.screenY === end.screenY &&
      s.timeStamp <= end.timeStamp && (!i || s.timeStamp >= samples[i - 1]!.timeStamp))
}

// The window itself moves. clientX/Y would subtract that movement twice.
export function velocity(samples: Sample[], end: Sample): Vector | undefined {
  const last = samples.at(-1)
  if (!last || !Number.isFinite(end.timeStamp) || !Number.isFinite(last.timeStamp) || end.timeStamp < last.timeStamp) return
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
  if (dt < minVelocityMs / 1000) return
  const x = (end.screenX - start.screenX) / dt
  const y = (end.screenY - start.screenY) / dt
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  return [x, y]
}

// Keep pointer capture in the webview only on capable hosts. OS title-bar
// dragging may swallow pointerup, so it never enters this path.
export function beginGrip(host: Desktop, { anchor, first }: Grip, revision: number,
  done: (ok: boolean, confirmed: boolean, grant?: ReleaseGrant) => void, attempt?: () => void, precise?: () => void,
  started?: () => void) {
  const mark = dragTrace?.current()
  const samples: Sample[] = [first]
  const scale = window.devicePixelRatio
  let active = true
  let released = false
  let forced = false
  let tracking = false
  let sampledUp = false
  let moved = true
  let placed = false
  let unlocked = false
  const long = attempt && window.setTimeout(attempt, 1200)
  const timeout = 30_000
  let requested = performance.now()
  let limit = window.setTimeout(checkCapture, timeout)
  // A stationary primary pointer can be held indefinitely. Keep the timeout
  // for missing capture events, failed handshakes and stalled native moves.
  function checkCapture() {
    const remaining = tracking ? timeout - (performance.now() - requested) : timeout
    if (!released && placed && remaining > 0 && first.target instanceof Element &&
      first.target.hasPointerCapture?.(first.pointerId)) {
      limit = window.setTimeout(checkCapture, remaining)
      return
    }
    abort()
  }
  const listeners = new AbortController()
  async function unlock(speed?: Vector) {
    if (unlocked) return
    unlocked = true
    mark?.('unlock')
    if (speed && placed && host.releaseGrip) return host.releaseGrip(speed, revision)
    await host.interaction?.(false)
  }
  function cancel() {
    if (!active) return
    active = false
    window.clearTimeout(limit)
    window.clearTimeout(long)
    listeners.abort()
    window.removeEventListener('blur', abort)
    void unlock().catch(() => {})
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
        requested = performance.now()
        // X11 checks the button and pointer in one native sample. Ignore
        // late moves without undoing an earlier hold. Older hosts return null.
        if (await host.grip!(anchor, revision) === false) {
          sampledUp = true
          return
        }
        if (active && !placed && !forced) started?.()
        placed = true
      }
    } finally {
      tracking = false
    }
  }
  mark?.('grip')
  mark?.('lock')
  let pending = host.interaction!(true).then(follow).catch(abort)
  function force() {
    if (!forced) precise?.()
    forced = true
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== first.pointerId || e === first) return
    if (!(e.buttons & 1)) return abort()
    if (e.shiftKey || scale !== window.devicePixelRatio) force()
    samples.push(e)
    if (samples.length > 32) samples.shift()
    moved = true
    if (placed && !tracking && !sampledUp) pending = follow().catch(abort)
  }
  function release(e: PointerEvent) {
    if (e.pointerId !== first.pointerId || e.button !== 0 || !e.isPrimary) return
    released = true
    listeners.abort()
    window.clearTimeout(long)
    const preciseDrop = forced || e.shiftKey || scale !== window.devicePixelRatio
    const speed = preciseDrop ? undefined : velocity(samples, e)
    // A complete press/move/release may precede the native lock. Never
    // issue a delayed track_grip against a cursor that has since moved.
    const sample = releaseSample(anchor, scale, e)
    const still = !preciseDrop && !speed && sample && e.buttons === 0 &&
      samples[0] === first && isShortStationaryRelease(samples, e)
    void pending.then(async () => {
      if (!active) return
      if (host.confirmDrag) {
        mark?.('confirm')
        const moved = await host.confirmDrag({ schema: 1, revision, grip: true, sample: placed ? undefined : sample })
        if (!active) return
        mark?.(moved === null ? 'confirm-unknown' : moved ? 'confirm-yes' : 'confirm-no')
        if (moved && !placed && !forced && !e.shiftKey) started?.()
        placed = moved ?? placed
        // Ask for the ordinary placement grant only after explicit native
        // confirmation. A successful track alone does not prove movement.
        if (moved === true && still && !document.hidden && scale === window.devicePixelRatio) return unlock([0, 0])
      }
      return unlock(speed)
    }).then(grant => {
      if (!active) return
      cancel()
      done(placed, placed && !!grant, grant)
    }).catch(abort)
  }
  const { signal } = listeners
  window.addEventListener('keydown', e => { if (e.key === 'Shift') force() }, { signal })
  window.addEventListener('pointermove', move, { signal })
  window.addEventListener('pointerup', release, { signal })
  window.addEventListener('pointercancel', lost, { signal })
  window.addEventListener('lostpointercapture', lost, { signal })
  window.addEventListener('blur', abort)
  return cancel
}

type Frame = {
  action: Action; message: string; flight?: Flight
  phase?: 'airborne' | 'falling' | 'collision'; round: number
}
type Landing = { phase: 'land-hard' | 'land-soft' | 'dizzy'; round: number }

// Phase cues may only decorate this one native ticket. No local timer, impact,
// approximate landing time or delayed channel message can publish a land.
export function useFlight(identity: string) {
  const [frame, set] = useState<Frame>()
  const [landing, landed] = useState<Landing>()
  const [notice, explain] = useState('')
  const token = useRef(0)
  const timers = useRef<number[]>([])
  const stop = useCallback(() => {
    token.current++
    timers.current.forEach(clearTimeout)
    timers.current = []
    set(undefined)
    landed(undefined)
    explain('')
  }, [])
  useLayoutEffect(() => stop, [identity, stop])
  function launch(toss: NonNullable<Desktop['toss']>, grant: ReleaseGrant, revision: number, land: (hard: boolean) => void,
    settle?: (end: SideFinish) => void) {
    stop()
    const round = token.current
    let received: Flight | undefined
    const drop = !grant.fast
    set({ action: 'dragging', message: drop ? '轻轻放下' : '起飞啦！', round })
    const waiting = window.setTimeout(stop, 5000)
    timers.current.push(waiting)
    let air: Frame
    let collision: number | undefined
    function impact(flight: Flight, quota = false) {
      window.clearTimeout(collision)
      set({ action: 'touched', phase: 'collision', message: quota ? '哎呀，碰到额度条啦！' : '咚！', flight, round })
      collision = window.setTimeout(() => {
        collision = undefined
        if (token.current === round) set(air)
      // A forehead bump gets time to recoil. Landing or re-grabbing still
      // retires the whole ticket immediately, including this timer.
      }, quota ? 650 : interactionFor('collision')!.durationMs)
      timers.current.push(collision)
    }
    void toss(grant, revision, flight => {
      if (token.current !== round) return
      const next = flight.progress
      if (received && (!next || !received.progress || next.step <= received.progress.step)) return
      if (!received) {
        window.clearTimeout(waiting)
        // The paired receipt barrier follows the last physical frame.
        timers.current.push(window.setTimeout(stop, flight.ms + 1700))
      }
      const quota = next?.quota && !received?.progress?.quota
      const hits = received?.progress?.hits ?? 0
      received = flight
      const falling = next?.falling ?? drop
      air = { action: 'moving', phase: falling ? 'falling' : 'airborne', round,
        message: drop ? '轻轻放下' : flight.glide ? '滑翔中…' : falling ? '下落中…' : '腾空啦！', flight }
      if (quota) impact(flight, true)
      else if (next && next.hits > hits && !next.quota) impact(flight)
      else if (collision === undefined) set(air)
    }).catch(() => undefined).then(result => {
      if (token.current !== round) return
      stop()
      if (!result || document.hidden) return
      if (result.status !== 'landed') {
        if (result.status === 'blocked' || (received && (result.status === 'entered' || result.status === 'stopped'))) {
          settle?.(result)
          const reason = result.status === 'blocked' ? '没有安全空位，已留在原处'
            : result.status === 'stopped' && result.reason
          if (reason) {
            explain(reason)
            timers.current.push(window.setTimeout(() => explain(''), 3000))
          }
        }
        return
      }
      if (!received) return
      // One legacy event, even if a hard landing has a follow-up pose.
      land(received.hard)
      landed({ phase: received.hard ? 'land-hard' : 'land-soft', round })
      if (received.hard) {
        const current = token.current
        timers.current.push(window.setTimeout(() => {
          if (token.current === current) landed({ phase: 'dizzy', round })
        }, interactionFor('land-hard')!.durationMs))
      }
    })
  }
  return { frame, landing, notice, stop, launch }
}
