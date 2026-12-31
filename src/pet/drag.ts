import type { Desktop } from '../desktop'

// startDragging may resolve as soon as the OS takes over the pointer.
// Prefer a local release. If the window manager swallows it, wait for
// movement to settle. Even a stalled IPC must release the interaction lock.
export function beginDrag(host: Desktop, done: (ok: boolean, confirmed: boolean) => void,
  tug?: { pointerId: number; attempt?: () => void; started?: () => void }) {
  let active = true
  let stop: (() => void) | undefined
  let quiet: number | undefined
  let accepted = false
  let released = false
  let confirmed = false
  let cancelled = false
  const longDrag = tug?.attempt && window.setTimeout(tug.attempt, 1_200)
  const limit = window.setTimeout(() => finish(false), 30_000)

  function cancel() {
    active = false
    window.clearTimeout(limit)
    window.clearTimeout(longDrag)
    window.clearTimeout(quiet)
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', abortPointer)
    stop?.()
    void host.interaction?.(false).catch(() => {})
  }
  function finish(ok: boolean) {
    if (!active) return
    cancel()
    done(ok, confirmed)
  }
  function abortPointer(event: PointerEvent) {
    if (released || !tug || event.pointerId !== tug.pointerId) return
    cancelled = true
    window.clearTimeout(longDrag)
  }
  function release(event: PointerEvent) {
    if (released || event.button !== 0 || (tug && event.pointerId !== tug.pointerId)) return
    window.clearTimeout(longDrag)
    // A quiet position stream is sufficient to unlock, but never grants
    // permission to move away while the OS may still have the pointer.
    confirmed = !cancelled && !event.shiftKey
    released = true
    if (accepted) finish(true)
  }
  function settle() {
    if (!active || !accepted) return
    window.clearTimeout(quiet)
    quiet = window.setTimeout(() => finish(true), 350)
  }

  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', abortPointer)
  void host.watchMove?.(settle).then(off => {
    if (active) stop = off
    else off()
  }).catch(() => {}) // Still have the pointer event and the quiet timer.
  void host.interaction?.(true).catch(() => {})
  void host.drag().then(() => {
    if (!active) return
    accepted = true
    if (!cancelled && (!released || confirmed)) tug?.started?.()
    if (released) finish(true)
    else settle()
  }, () => finish(false))
  return cancel
}
