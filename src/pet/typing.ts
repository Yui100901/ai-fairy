import { openChannel } from '../runtime/channel'
import { localSignal } from '../runtime/signals'
import { useLayoutEffect, useRef, useState } from 'react'

// One anonymous pulse at most every 350 ms, local to this application.
// The keyboard event, field, pet identities and input content never cross the bus.
function channel() {
  try { return openChannel('ai-fairy:typing:v1') }
  catch { return undefined }
}

export function useTypingPulse(enabled: boolean) {
  useLayoutEffect(() => {
    if (!enabled) return
    const bus = channel()
    if (!bus) return
    let next = 0
    const pulse = (event: KeyboardEvent) => {
      if (document.hidden || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      const field = event.target
      if (!(field instanceof HTMLTextAreaElement ||
        field instanceof HTMLInputElement && ['text', 'search'].includes(field.type))) return
      if (field.disabled || field.readOnly || field.closest('[data-private]') ||
        /password|one-time-code|cc-/i.test(field.autocomplete)) return
      const now = performance.now()
      if (now < next) return
      next = now + 350
      bus.postMessage(true)
    }
    document.addEventListener('keydown', pulse, true)
    return () => {
      document.removeEventListener('keydown', pulse, true)
      bus.close()
    }
  }, [enabled])
}

export function useTypingEcho(enabled: boolean, pulse?: number, local = true,
  scope?: { owner?: string; revision: string; desktop: boolean }) {
  const { owner = 'local', revision, desktop = true } = scope ?? {}
  const [active, set] = useState(false)
  const last = useRef(0)
  const previousOwner = useRef(owner)
  const tick = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    set(false)
    if (previousOwner.current !== owner) last.current = 0
    previousOwner.current = owner
    if (pulse !== undefined && Number.isSafeInteger(pulse)) last.current = Math.max(pulse, last.current)
    if (!enabled) return
    const signal = localSignal(owner, 'attention.typing')
    const bus = local ? channel() : undefined
    let timer: number | undefined
    const now = () => Math.trunc(performance.now())
    const end = () => {
      window.clearTimeout(timer)
      signal.end(now())
      set(false)
    }
    const hide = () => { if (document.hidden) end() }
    const beat = () => {
      if (tick.current !== beat || document.hidden) return
      const at = now()
      if (!signal.extend(at, at + 850)) return
      set(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(end, 850)
    }
    document.addEventListener('visibilitychange', hide)
    tick.current = beat
    if (bus) bus.onmessage = ({ data }) => { if (data === true) beat() }
    return () => {
      tick.current = undefined
      document.removeEventListener('visibilitychange', hide)
      window.clearTimeout(timer)
      signal.end(now())
      bus?.close()
    }
    // A pulse renews this session. Changing the owner or grants retires it.
  }, [enabled, local, desktop, owner, revision])
  // A platform may provide its own anonymous activity counter. Never replay
  // the last value when a paused window starts accepting activity again.
  useLayoutEffect(() => {
    if (pulse === undefined || !Number.isSafeInteger(pulse) || pulse <= last.current) return
    last.current = pulse
    if (desktop) tick.current?.()
  }, [pulse, desktop])
  return enabled && active
}
