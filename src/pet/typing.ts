import { openChannel } from '../runtime/channel'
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

export function useTypingEcho(enabled: boolean, pulse?: number, local = true) {
  const [active, set] = useState(false)
  const last = useRef(pulse)
  const tick = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    set(false)
    if (!enabled) return
    const bus = local ? channel() : undefined
    let timer: number | undefined
    const beat = () => {
      if (tick.current !== beat || document.hidden) return
      set(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => set(false), 850)
    }
    tick.current = beat
    if (bus) bus.onmessage = ({ data }) => { if (data === true) beat() }
    return () => {
      tick.current = undefined
      window.clearTimeout(timer)
      bus?.close()
    }
  }, [enabled, local])
  // A platform may provide its own anonymous activity counter. Never replay
  // the last value when a paused window starts accepting activity again.
  useLayoutEffect(() => {
    if (pulse !== last.current && pulse !== undefined && Number.isSafeInteger(pulse) && pulse > 0) {
      tick.current?.()
    }
    last.current = pulse
  }, [pulse])
  return enabled && active
}
