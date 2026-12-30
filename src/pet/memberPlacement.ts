import { useLayoutEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { groupLayout } from './groupLayout'

type Layout = ReturnType<typeof groupLayout>
export interface MemberDrag { member?: number; anchor: [number, number] }
export type PlaceMembers = (drag?: MemberDrag) => Promise<Layout>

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
        if (generation.current === request) setLayout(next)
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
      window.clearInterval(timer)
      window.removeEventListener('resize', refresh)
      document.removeEventListener('visibilitychange', refresh)
      stop?.()
    }
  }, [place, host, revision])

  function start(pointerId: number, surface: HTMLElement | null, drag: MemberDrag, finish: (ok: boolean) => void) {
    const token = ++generation.current
    // A player can switch buttons on a free action or a DPI transition.
    // Keep capture on the persistent surface, including for the menu handle.
    surface?.setPointerCapture?.(pointerId)
    const cancel = trackMember(pointerId, surface, drag, place!, host?.interaction, next => {
      if (token === generation.current) setLayout(next)
    }, finish, () => { abortActive.current = undefined })
    abortActive.current = () => {
      cancel()
      finish(false)
    }
    return cancel
  }
  return { layout: place ? layout : undefined, start: place ? start : undefined }
}

// A single pending cursor sample suffices, even if the native window is
// moving between displays. Always flush the last sample before unlocking.
function trackMember(pointerId: number, surface: HTMLElement | null, drag: MemberDrag, place: PlaceMembers,
  interaction: Desktop['interaction'], show: (layout: Layout) => void, finish: (ok: boolean) => void,
  unlock: () => void) {
  let active = true
  let pending = false
  let requested = true
  let released = false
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
      while (active && requested) {
        requested = false
        const next = await place(drag)
        if (active) show(next)
      }
      if (released) end(true)
    } catch { end(false) }
    finally { pending = false }
  }
  function move(event: PointerEvent) {
    if (released || event.pointerId !== pointerId) return
    requested = true
    void flush()
  }
  function release(event: PointerEvent) {
    if (released || event.pointerId !== pointerId || event.button !== 0) return
    released = true
    requested = true
    void flush()
  }
  function abort(event: PointerEvent) {
    if (event.type === 'lostpointercapture' && event.target !== surface) return
    if (!released && event.pointerId === pointerId) end(false)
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
