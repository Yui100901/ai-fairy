import { beginCapturedDrag } from './capturedDrag'
import type { Desktop } from '../desktop'
import type { Vector } from './gravity'
import { dragTrace } from './dragTrace'

export type DragCheck = {
  schema: 1
  revision: number
  grip: boolean
  ticket?: number
  sample?: { anchor: Vector; local: Vector; scale: number; at: number }
}
export type Origin = { pointerId: number; anchor: Vector; revision: number; captured: boolean; track?: boolean }

export function releaseSample(anchor: Vector, scale: number, e: PointerEvent): DragCheck['sample'] {
  if (e.isPrimary && !document.hidden && scale === window.devicePixelRatio) {
    return { anchor, local: [e.clientX, e.clientY], scale, at: Date.now() }
  }
}

// startDragging may resolve as soon as the OS takes over the pointer.
// Prefer a local release. If the window manager swallows it, wait for
// movement to settle. Even a stalled IPC must release the interaction lock.
export function beginDrag(host: Desktop, done: (ok: boolean | 'stationary', confirmed: boolean) => void,
  tug?: { pointerId: number; attempt?: () => void; started?: () => void }, origin?: Origin) {
  if (origin?.track) return beginCapturedDrag(host, origin, done, tug)
  const mark = dragTrace?.current()
  let active = true
  let stop: (() => void) | undefined
  let quiet: number | undefined
  let accepted = false
  let released = false
  let confirmed = false
  let cancelled = false
  let checking = false
  let observed = false
  let started = false
  let sample: DragCheck['sample']
  const scale = window.devicePixelRatio
  const pointer = origin?.pointerId ?? tug?.pointerId
  const revision = origin?.revision ?? host.solo?.visual.revision
  const verify = revision !== undefined ? host.confirmDrag : undefined
  let ticket: number | undefined
  const longDrag = tug?.attempt && window.setTimeout(tug.attempt, 1_200)
  const limit = window.setTimeout(() => finish(false), 30_000)

  function cancel() {
    if (!active) return
    active = false
    window.clearTimeout(limit)
    window.clearTimeout(longDrag)
    window.clearTimeout(quiet)
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', abortPointer)
    window.removeEventListener('lostpointercapture', abortPointer)
    window.removeEventListener('blur', loseFocus)
    stop?.()
    if (mark && host.interaction) mark('unlock')
    void host.interaction?.(false).catch(() => {})
  }
  function finish(ok: boolean | 'stationary') {
    if (!active) return
    cancel()
    done(ok, ok === true && confirmed)
  }
  function start() {
    if (started || cancelled || (released && !confirmed)) return
    started = true
    tug?.started?.()
  }
  function check() {
    if (!active || checking) return
    if (host.solo && ticket === undefined) return finish(true)
    if (!verify || revision === undefined) return finish(ticket === undefined ? true : 'stationary')
    checking = true
    window.clearTimeout(quiet)
    void locking.then(async locked => {
      if (!active) return
      if (!locked) return finish(false)
      if (ticket !== undefined && cancelled) return finish('stationary')
      mark?.('confirm')
      const moved = await verify({ schema: 1, revision, grip: false,
        ...(ticket !== undefined && { ticket }),
        sample: !cancelled && !observed ? sample : undefined })
      if (!active) return
      mark?.(moved === null ? 'confirm-unknown' : moved ? 'confirm-yes' : 'confirm-no')
      if (ticket !== undefined && (cancelled || moved !== true)) return finish('stationary')
      if (moved !== false) start()
      finish(moved === false ? 'stationary' : true)
    }).catch(() => finish(false))
  }
  function loseFocus() {
    cancelled = true
    confirmed = false
    window.clearTimeout(longDrag)
  }
  function abortPointer(event: PointerEvent) {
    if (!released && event.pointerId === pointer) loseFocus()
  }
  function release(event: PointerEvent) {
    if (released || event.button !== 0 || (pointer !== undefined && event.pointerId !== pointer)) return
    window.clearTimeout(longDrag)
    // A quiet position stream is sufficient to unlock, but never grants
    // permission to move away while the OS may still have the pointer.
    confirmed = !cancelled && !event.shiftKey
    released = true
    if (origin?.captured) sample = releaseSample(origin.anchor, scale, event)
    if (accepted) check()
  }
  function settle() {
    if (!active || !accepted || checking) return
    window.clearTimeout(quiet)
    quiet = window.setTimeout(check, 350)
  }

  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', abortPointer)
  if (verify) {
    window.addEventListener('lostpointercapture', abortPointer)
    window.addEventListener('blur', loseFocus)
  }
  void host.watchMove?.(() => {
    if (!active) return
    observed = true
    if (accepted) start()
    settle()
  }).then(off => {
    if (active) stop = off
    else off()
  }).catch(() => {}) // Still have the pointer event and the quiet timer.
  if (mark && host.interaction) mark('lock')
  const locking = host.interaction?.(true).then(() => {
    if (active) mark?.('lock-ok')
    return true
  }, () => {
    if (active) mark?.('lock-error')
    return false
  }) ?? Promise.resolve(false)
  mark?.('drag')
  void host.drag().then(issued => {
    if (!active) return
    mark?.('drag-ok')
    if (typeof issued === 'number') ticket = issued
    accepted = true
    if (!verify || observed) start()
    if (released) check()
    else settle()
  }, () => {
    if (active) mark?.('drag-error')
    finish(false)
  })
  return cancel
}
