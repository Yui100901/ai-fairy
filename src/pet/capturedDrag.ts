import type { Desktop } from '../desktop'
import type { Origin } from './drag'
import { dragTrace } from './dragTrace'

// X11 move loops can take the pointer after button-up or consume its release.
// Keep WebKit's capture. Motion only asks the native owner to sample its own
// cursor with the primary button down. Never send a destination or start a WM
// drag here, even if a reply arrives after the pointer was released.
export function beginCapturedDrag(host: Desktop, origin: Origin,
  done: (ok: boolean | 'stationary', confirmed: boolean) => void,
  tug?: { attempt?: () => void; started?: () => void }) {
  const { anchor, pointerId, revision } = origin
  const scale = window.devicePixelRatio
  const mark = dragTrace?.current()
  const listeners = new AbortController()
  const { signal } = listeners
  const long = tug?.attempt && window.setTimeout(tug.attempt, 1200)
  const limit = window.setTimeout(abort, 30_000)
  let active = true, released = false, ready = false, dirty = true, busy = false
  let ticket: number | undefined
  let started = false
  const stops: (() => void)[] = []
  function keep(stop: () => void) {
    if (active) stops.push(stop)
    else stop()
  }
  function start() {
    if (!active || started) return
    started = true
    tug?.started?.()
  }
  function cancel() {
    if (!active) return
    active = false
    listeners.abort()
    window.removeEventListener('blur', abort)
    document.removeEventListener('visibilitychange', visibility)
    window.clearTimeout(long)
    window.clearTimeout(limit)
    stops.forEach(stop => stop())
    mark?.('unlock')
    void host.interaction?.(false).catch(() => {})
  }
  function abort() {
    if (!active) return
    cancel()
    done('stationary', false)
  }
  function visibility() {
    if (document.hidden) abort()
  }
  function lost(e: PointerEvent) {
    if (e.pointerId === pointerId) abort()
  }
  async function follow() {
    busy = true
    try {
      while (active && !released && dirty) {
        dirty = false
        await host.trackDrag!({ schema: 1, revision, ticket, anchor })
      }
    } finally {
      busy = false
    }
  }
  void host.watchRecall?.(abort).then(keep).catch(() => {})
  mark?.('x11')
  mark?.('lock')
  let pending = host.interaction!(true).then(async () => {
    if (!active) return
    mark?.('lock-ok')
    // The standalone host issues a ticket without a system move on X11.
    if (host.solo) {
      const issued = await host.drag()
      if (typeof issued !== 'number') return abort()
      ticket = issued
    }
    if (!active || released) return
    if (tug?.started) void host.watchMove?.(start).then(keep).catch(() => {})
    ready = true
    await follow()
  }).catch(abort)
  window.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return
    if (!(e.buttons & 1) || scale !== window.devicePixelRatio) return abort()
    dirty = true
    if (ready && !busy) pending = follow().catch(abort)
  }, { signal })
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId || e.button !== 0 || !e.isPrimary) return
    released = true
    listeners.abort()
    window.clearTimeout(long)
    const precise = e.shiftKey || scale !== window.devicePixelRatio
    void pending.then(async () => {
      if (!active) return
      mark?.('confirm')
      const moved = await host.confirmDrag!({ schema: 1, revision, ticket, grip: false })
      if (!active) return
      mark?.(moved ? 'confirm-yes' : 'confirm-no')
      if (moved && !precise) start()
      cancel()
      done(moved ? true : 'stationary', !!moved && !precise)
    }).catch(abort)
  }, { signal })
  window.addEventListener('keydown', e => { if (e.key === 'Escape') abort() }, { signal })
  window.addEventListener('pointercancel', lost, { signal })
  window.addEventListener('lostpointercapture', lost, { signal })
  window.addEventListener('blur', abort)
  document.addEventListener('visibilitychange', visibility)
  return cancel
}
