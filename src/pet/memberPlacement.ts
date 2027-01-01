import { useLayoutEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { groupLayout } from './groupLayout'

type Layout = ReturnType<typeof groupLayout>
export interface MemberDrag { member?: number; anchor: [number, number]; mouse?: true }
export type PlaceMembers = (drag?: MemberDrag) => Promise<Layout | null>

export function useMemberPlacement(host: Desktop | undefined, enabled: boolean, revision: string) {
  const [layout, setLayout] = useState<Layout>()
  const generation = useRef(0)
  const abortActive = useRef<(() => void) | undefined>(undefined)
  const place = enabled ? host?.placeMembers : undefined
  useLayoutEffect(() => {
    if (!place) {
      setLayout(undefined)
      return
    }
    let live = true
    let stop: (() => void) | undefined
    const refresh = () => {
      if (!live || abortActive.current || document.hidden) return
      const request = ++generation.current
      void place().then(next => {
        if (next && generation.current === request) setLayout(next)
      }).catch(() => {}) // Keep the last geometry while the OS is changing displays.
    }
    refresh()
    window.addEventListener('resize', refresh)
    document.addEventListener('visibilitychange', refresh)
    void host?.watchRecall?.(() => {
      if (!live) return
      abortActive.current?.()
      refresh()
    }).then(off => {
      if (live) stop = off
      else off()
    }).catch(() => {})
    // A secondary display can disappear without resizing the primary WebView.
    const timer = window.setInterval(refresh, 4000)
    return () => {
      live = false
      generation.current++
      abortActive.current?.()
      window.clearInterval(timer)
      window.removeEventListener('resize', refresh)
      document.removeEventListener('visibilitychange', refresh)
      stop?.()
    }
  }, [place, host, revision])

  function start(pointerId: number, surface: HTMLElement | null, drag: MemberDrag, finish: (ok: boolean) => void,
    started?: () => void) {
    abortActive.current?.()
    const token = ++generation.current
    // A player can switch buttons on a free action or a DPI transition.
    // Keep capture on the persistent surface, including for the menu handle.
    surface?.setPointerCapture?.(pointerId)
    const cancel = trackMember(pointerId, surface, drag, place!, host?.interaction, next => {
      if (token === generation.current) setLayout(next)
    }, finish, () => { abortActive.current = undefined }, started)
    abortActive.current = () => {
      cancel()
      finish(false)
    }
    return cancel
  }
  return { layout: place ? layout : undefined, start: place ? start : undefined }
}

// Each native call samples the current desktop cursor. Only coalesce moves
// during a live grab. A pending request at release is the last valid sample
// and must never trigger another read.
function trackMember(pointerId: number, surface: HTMLElement | null, drag: MemberDrag, place: PlaceMembers,
  interaction: Desktop['interaction'], show: (layout: Layout) => void, finish: (ok: boolean) => void,
  unlock: () => void, started?: () => void) {
  let active = true
  let pending = false
  let requested = false
  let released = false
  let placed = false
  let sampledUp = false
  const timeout = window.setTimeout(() => end(false), 30000)
  function cancel() {
    if (!active) return
    active = false
    window.clearTimeout(timeout)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', abort)
    window.removeEventListener('lostpointercapture', abort)
    window.removeEventListener('blur', blur)
    if (surface?.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId)
    unlock()
    void interaction?.(false).catch(() => {})
  }
  function end(ok: boolean) {
    if (!active) return
    cancel()
    finish(ok)
  }
  async function flush() {
    if (!active || pending) return
    pending = true
    try {
      do {
        requested = false
        const next = await place(drag)
        if (!next) {
          sampledUp = true
          return
        }
        placed = true
        if (active && started) {
          started()
          started = undefined
        }
        // A confirmed release unlocks input immediately. The generation
        // check in show rejects its receipt after a new drag or revision.
        if (active || released) show(next)
      } while (active && requested)
    } catch { end(false) }
    finally { pending = false }
  }
  function move(event: PointerEvent) {
    if (!active || event.pointerId !== pointerId) return
    if (!(event.buttons & 1)) return end(false)
    if (sampledUp) return
    requested = true
    void flush()
  }
  function release(event: PointerEvent) {
    if (!active || event.pointerId !== pointerId || event.button !== 0) return
    released = true
    // X11 samples the actual mouse button on the GTK thread. Once it is
    // up, another cursor read could only describe an unrelated movement.
    if (!drag.mouse && !pending) void flush()
    end(!drag.mouse || placed)
  }
  function abort(event: PointerEvent) {
    if (event.type === 'lostpointercapture' && event.target !== surface) return
    if (event.pointerId === pointerId) end(false)
  }
  function blur() { end(false) }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', abort)
  window.addEventListener('lostpointercapture', abort)
  window.addEventListener('blur', blur)
  void interaction?.(true).catch(() => {})
  void flush()
  return cancel
}
