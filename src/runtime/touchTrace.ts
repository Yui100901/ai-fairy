type TouchResult = 'miss' | 'sent' | 'invalid' | 'future' | 'expired' | 'duplicate' | 'capacity' |
  'muted' | 'busy' | 'received' | 'unselected' | 'cancelled' | 'shown' | 'painted'
export type TouchTrace = (result: TouchResult) => void

let unmatched = 0
// Join the window and house observations by a short number from newId().
// Never emit the raw payload. Misses and malformed IDs stay local.
export function touchTrace(eventId?: unknown, sent?: unknown, received?: number): TouchTrace | undefined {
  if (import.meta.env.MODE !== 'test' || typeof window === 'undefined') return
  const random = typeof eventId === 'string' && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(eventId)
  const serial = random ? parseInt(eventId.replaceAll('-', '').slice(0, 12), 16) : --unmatched
  const offsetMs = typeof sent === 'number' && Number.isSafeInteger(sent) && received !== undefined
    ? sent - received : undefined
  return result => window.dispatchEvent(new CustomEvent('ai-fairy:touch-check', {
    detail: { serial, result, offsetMs },
  }))
}
