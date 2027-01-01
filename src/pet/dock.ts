import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Desktop } from '../desktop'
import { dragTrace } from './dragTrace'

export type WallWatch = { requestId: number; near: boolean }
export type WallUpdate = { requestId: number; near: boolean | null }
type Side = 'auto' | 'left' | 'right'
type Mode = 'free' | 'edge' | 'peek'
type Spot = { monitor: string; x: number; y: number }
type Position = { point: Spot; right: boolean }
type Preference = {
  mode: Mode; side: Side; snap: Mode
  decided?: true
  position?: Position
  free?: Spot
}
export type EdgeRequest = { op: 'read' }
  | { op: 'dock'; right: boolean | null; preferred: Spot | null; snap: boolean }
  | { op: 'restore'; point: Spot }
export type EdgeReply = Position & { before: Spot; gap: number; joined?: boolean; display?: string }
type Status = Awaited<ReturnType<NonNullable<Desktop['status']>>>
export const supported = (status?: Status) => status?.mode === 'desktop' && status.canPosition
const defaults: Preference = { mode: 'free', side: 'auto', snap: 'free' }
const validMode = (value: unknown) => value === 'free' || value === 'edge' || value === 'peek'
const validPoint = (value?: Spot) => value && typeof value.monitor === 'string' &&
  value.monitor.length > 0 && value.monitor.length <= 512 &&
  [value.x, value.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)

export function readDock(raw: string | null): Preference {
  if (raw === null) return { ...defaults, snap: 'peek' }
  try {
    const { mode, side, snap, position, free, decided } = JSON.parse(raw)
    if (!validMode(mode) || !validMode(snap) || !['auto', 'left', 'right'].includes(side)) return defaults
    return { mode, side, snap, ...(snap === 'free' && decided === true && { decided: true as const }),
      position: validPoint(position?.point) && typeof position.right === 'boolean' ? position : undefined,
      free: validPoint(free) ? free : undefined }
  } catch { return defaults }
}

const dockKey = (id: string) => 'ai-fairy:dock:v1:' + id

// Explicit defaults also forget snap and side. Ordinary recall preserves them.
export function resetDockSettings(id: string) {
  const key = dockKey(id)
  localStorage.removeItem(key)
  window.dispatchEvent(new Event(key))
}

// Machine-local placement deliberately lives outside profile/export data.
// Read fresh on each write so a settings edit can't lose the saved return point.
export function useDockSettings(id: string) {
  const key = dockKey(id)
  const subscribe = useCallback((notify: () => void) => {
    const changed = (event: StorageEvent) => { if (!event.key || event.key === key) notify() }
    window.addEventListener('storage', changed)
    window.addEventListener(key, notify)
    return () => {
      window.removeEventListener('storage', changed)
      window.removeEventListener(key, notify)
    }
  }, [key])
  const read = useCallback(() => {
    try { return localStorage.getItem(key) } catch { return null }
  }, [key])
  const raw = useSyncExternalStore(subscribe, read)
  const [failed, fail] = useState(false)
  const update = useCallback((patch: Partial<Preference>) => {
    try {
      const current = read()
      const value = JSON.stringify({ ...readDock(current), ...patch, ...(patch.snap === 'free' && { decided: true }) })
      if (value !== current) {
        localStorage.setItem(key, value)
        window.dispatchEvent(new Event(key))
      }
      fail(false)
    } catch { fail(true) }
  }, [key, read])
  const value = readDock(raw)
  return { value, update, failed, offer: value !== defaults && value.snap === 'free' && !value.decided }
}

const reset = { mode: 'free' as const, position: undefined, free: undefined }

export function useEdgeRecall(host: Desktop | undefined, clear: () => void) {
  useEffect(() => {
    let active = true
    let cancel: (() => void) | undefined
    void host?.watchRecall?.(() => { if (active) clear() }).then(off => {
      if (active) cancel = off
      else off()
    }).catch(() => {})
    return () => { active = false; cancel?.() }
  }, [host, clear])
}

// Gap in logical pixels, measured on the current monitor. Hysteresis prevents
// a few pixels of hand tremor from repeatedly arming and disarming the edge.
export function candidate(sample: EdgeReply, side: Side, previous?: boolean) {
  if (sample.joined || (side !== 'auto' && sample.right !== (side === 'right'))) return
  if (sample.gap <= (sample.right === previous ? 32 : 20)) return sample.right
}

export function useDock(id: string, host: Desktop | undefined, status: Status | undefined,
  hidden: boolean, dragging: boolean, layout: string) {
  const enabled = !!host?.edge && supported(status)
  const { value, update, failed } = useDockSettings(id)
  const { mode, side, snap, position, free } = value
  // A fast throw already owns its native position. Keep the transient
  // arrival separate from saved manual docking and slow-drag preferences.
  const [arrival, arrive] = useState<EdgeReply & WallWatch>()
  const active = enabled && mode !== 'free'
  const [reason, explain] = useState('')
  const [armed, arm] = useState<boolean>()
  const generation = useRef(0)
  const gesture = useRef<{ start: Promise<EdgeReply | undefined>; free?: Spot; released: boolean }>(undefined)
  const measure = useRef<() => void>(undefined)
  useLayoutEffect(() => () => { gesture.current = undefined }, [id, host, enabled, hidden, layout, side, snap])
  const entering = useRef<{ restore: boolean }>(undefined)
  const pending = useRef(false)
  const fastUntil = useRef(0)
  const clear = useCallback(() => {
    generation.current++
    pending.current = false
    gesture.current = undefined
    arrive(undefined)
    update(reset)
    explain('')
  }, [update])
  useEdgeRecall(host, clear)
  useLayoutEffect(() => () => arrive(undefined), [id, host, layout, enabled, hidden])
  useLayoutEffect(() => {
    if (active || free || dragging) arrive(undefined)
  }, [active, free?.monitor, dragging])
  function enter(edge: EdgeReply, requestId: number) {
    if (!enabled || hidden) return
    gesture.current = undefined
    explain('')
    arrive({ ...edge, requestId, near: false })
  }
  // Native validation owns the struck side, proximity and seam. Updates are
  // acknowledged in the existing life sample, without another polling loop.
  function observe(update: WallUpdate) {
    if (!arrival || update.requestId !== arrival.requestId) return
    if (update.near === null) {
      arrive(undefined)
      explain('侧边位置已变化，已保持全身可见')
    } else if (update.near !== arrival.near) arrive({ ...arrival, near: update.near })
  }

  // Only watch positions during an opted-in drag. Native validation runs
  // again on release, including the seam and occupied-slot checks.
  const target = useRef<boolean>(undefined)
  useEffect(() => {
    if (!dragging || !enabled || hidden || snap === 'free' || !host?.edge) return
    let active = true, loading = false
    let stop: (() => void) | undefined
    let timer: number | undefined
    const inspect = async () => {
      if (!active || loading) return
      loading = true
      try {
        const sample = await host.edge!({ op: 'read' })
        if (active) {
          target.current = candidate(sample, side, target.current)
          arm(target.current)
        }
      } catch {
        target.current = undefined
        if (active) arm(undefined)
      } finally { loading = false }
    }
    let last = { x: window.screenX, y: window.screenY, at: performance.now() }
    measure.current = () => {
      // Hosts using OS drag (including solo) have no throw velocity. A
      // recent fast window movement still disqualifies a release there.
      const next = { x: window.screenX, y: window.screenY, at: performance.now() }
      const elapsed = next.at - last.at
      if (elapsed >= 8) {
        if (elapsed <= 110 && Math.hypot(next.x - last.x, next.y - last.y) >= .65 * elapsed) {
          fastUntil.current = next.at + 110
        }
        last = next
      }
    }
    const moved = () => {
      if (!active) return
      measure.current?.()
      if (timer !== undefined) return
      timer = window.setTimeout(() => { timer = undefined; void inspect() }, 48)
    }
    void inspect()
    void host.watchMove?.(moved).then(off => { if (active) stop = off; else off() }).catch(() => {})
    return () => {
      active = false
      stop?.()
      window.clearTimeout(timer)
      measure.current = undefined
      target.current = undefined
      arm(undefined)
    }
  }, [enabled, dragging, hidden, snap, side, host])

  // No work while free. Revalidate on wake, monitor/size changes and a slow
  // timer for external display changes without a webview resize notification.
  const point = position?.point
  const right = side === 'auto' ? position?.right ?? null : side === 'right'
  useLayoutEffect(() => {
    const edge = host?.edge
    if (!enabled || !edge || hidden || dragging || (!active && !free)) return
    const token = ++generation.current
    let busy = false
    const place = async () => {
      if (busy || token !== generation.current) return
      busy = true
      const first = active && !free ? { restore: false } : undefined
      entering.current = first
      try {
        if (import.meta.env.DEV && !active) dragTrace?.mark('edge-restore')
        const result = await edge(active ? { op: 'dock', right, preferred: point ?? null, snap: pending.current }
          : { op: 'restore', point: free! })
        if (token !== generation.current) return
        explain('')
        if (first?.restore) update({ ...reset, free: result.before })
        else if (active) {
          update({ free: free ?? result.before, position: { right: result.right, point: result.point } })
        } else update(reset)
        pending.current = false
      } catch (error) {
        if (token !== generation.current) return
        if (error === 'edge-busy') {
          if (first?.restore) clear()
          return
        }
        pending.current = false
        update(reset)
        explain(typeof error === 'string' ? error : '无法贴边，请换一侧或找回精灵')
      } finally {
        if (entering.current === first) entering.current = undefined
        busy = false
      }
    }
    void place()
    const timer = window.setInterval(place, 3000)
    window.addEventListener('focus', place)
    return () => {
      generation.current++
      entering.current = undefined
      window.clearInterval(timer)
      window.removeEventListener('focus', place)
    }
  }, [enabled, host, hidden, dragging, active, right, point?.monitor, point?.x, point?.y,
    free?.monitor, free?.x, free?.y, layout, update, clear])

  function detach() {
    // A member may be dragged with docking suspended. Forget the old
    // dock here too so cancelling the copies preserves the original's spot.
    if (mode !== 'free' || free || arrival) clear()
    else explain('')
    target.current = undefined
    fastUntil.current = 0
    gesture.current = enabled && snap !== 'free' && host?.edge
      ? { start: host.edge({ op: 'read' }).catch(() => undefined), free, released: false }
      : undefined
  }
  // The hint is throttled. Use a fresh read even if no move notification
  // arrived. A newer gesture, recall or preference change revokes this one.
  async function tryDock() {
    const current = gesture.current
    if (!current || !host?.edge) return false
    if (current.released) return
    current.released = true
    measure.current?.()
    if (performance.now() < fastUntil.current) return false
    const previous = target.current
    let timer: number | undefined
    try {
      const samples = await Promise.race([
        Promise.all([current.start, host.edge({ op: 'read' })]),
        new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 350) }),
      ])
      if (gesture.current !== current) return
      if (!samples) return false
      const [start, end] = samples
      if (!start || start.point.monitor !== end.point.monitor || start.display !== end.display ||
          candidate(end, side, previous) === undefined) return false
      pending.current = true
      update({ mode: snap, free: current.free ?? start.point, position: undefined })
      return true
    } catch { return gesture.current === current ? false : undefined }
    finally { window.clearTimeout(timer) }
  }
  function select(mode: Mode) {
    gesture.current = undefined
    if (arrival) {
      arrive(undefined)
      if (mode === 'free') return update({ ...reset, free: arrival.before })
    }
    // The first native placement owns the only copy of the pre-dock point
    // until its reply arrives. Keep that request alive when leaving early.
    if (entering.current) {
      entering.current.restore = mode === 'free'
      if (mode === 'free') return
    }
    update({ mode })
  }
  const peek = enabled && arrival || (active && mode === 'peek' && position)
  return { active: active || !!(enabled && arrival), enabled, mode: arrival ? 'peek' as const : mode, armed, detach, tryDock, select, enter, observe,
    wall: arrival && { requestId: arrival.requestId, near: arrival.near },
    restoring: enabled && !active && !!free,
    peek: peek ? peek.right ? 'right' as const : 'left' as const : undefined,
    reason: failed ? '无法保存本机贴边设置' : reason }
}

export function usePeek(host: Desktop | undefined, side: string | undefined, hovered: boolean,
  interacting: boolean, muted: boolean, work?: string, nativeNear?: boolean, leave?: () => void) {
  const [near, approach] = useState(false)
  const [open, expand] = useState(false)
  // Restoring a small silhouette can also replay mouseenter at its old
  // local point. Use the existing sampler to confirm the pointer is still
  // in the window before trusting a collapsed X11 hover.
  const checkHover = !open && hovered && !!leave && !!host?.edgeNear && nativeNear === undefined && !muted
  const wholeWindow = open || checkHover
  const leaveWindow = useEffectEvent(() => { if (hovered) leave?.() })
  useEffect(() => {
    approach(false)
    if (nativeNear !== undefined || !side || !host?.edgeNear || muted || interacting) return
    let active = true
    let timer: number | undefined
    const sample = async () => {
      try {
        const value = await host.edgeNear!(side === 'right', wholeWindow)
        if (active) {
          approach(value)
          // X11 can lose mouseleave as the expanding silhouette moves
          // away. The narrow approach strip cannot prove a window exit.
          if (wholeWindow && value === false) leaveWindow()
        }
      } catch { if (active) approach(false) }
      if (active) timer = window.setTimeout(sample, 140)
    }
    void sample()
    return () => { active = false; window.clearTimeout(timer) }
  }, [host, side, wholeWindow, muted, interacting, nativeNear])
  const reminder = work === 'work-waiting' || work === 'work-done'
  const show = (hovered && !checkHover) || (!muted && ((nativeNear ?? near) || reminder))
  useLayoutEffect(() => {
    if (!side) { expand(false); return }
    if (interacting) return
    const timer = window.setTimeout(() => expand(show), show ? 120 : 650)
    return () => window.clearTimeout(timer)
  }, [side, show, interacting])
  return side && !open && !interacting ? side : undefined
}
