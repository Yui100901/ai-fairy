import type { Desktop } from '../desktop'

// startDragging may resolve as soon as the OS takes over the pointer.
// Prefer a local release. If the window manager swallows it, wait for
// movement to settle. Even a stalled IPC must release the interaction lock.
export function beginDrag(host: Desktop, done: (ok: boolean) => void) {
  let active = true
  let stop: (() => void) | undefined
  let quiet: number | undefined
  let accepted = false
  let released = false
  const limit = window.setTimeout(() => finish(false), 30_000)

  function cancel() {
    active = false
    window.clearTimeout(limit)
    window.clearTimeout(quiet)
    window.removeEventListener('pointerup', release)
    stop?.()
    void host.interaction?.(false).catch(() => {})
  }
  function finish(ok: boolean) {
    if (!active) return
    cancel()
    done(ok)
  }
  function release(event: PointerEvent) {
    if (event.button !== 0) return
    released = true
    if (accepted) finish(true)
  }
  function settle() {
    if (!active || !accepted) return
    window.clearTimeout(quiet)
    quiet = window.setTimeout(() => finish(true), 350)
  }

  window.addEventListener('pointerup', release)
  void host.watchMove?.(settle).then(off => {
    if (active) stop = off
    else off()
  }).catch(() => {}) // Still have the pointer event and the quiet timer.
  void host.interaction?.(true).catch(() => {})
  void host.drag().then(() => {
    accepted = true
    if (released) finish(true)
    else settle()
  }, () => finish(false))
  return cancel
}
