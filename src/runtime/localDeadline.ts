// Only for local metric displays and validated instant touch messages. Call
// once at ingress, with a limit chosen by the receiver, and keep the result.
export function localDeadline(start: unknown, until: unknown, received: number, maxDuration: number):
  { start: number; until: number } | undefined {
  if (typeof start !== 'number' || !Number.isSafeInteger(start) ||
      typeof until !== 'number' || !Number.isSafeInteger(until) ||
      !Number.isSafeInteger(received) || !Number.isSafeInteger(maxDuration)) return
  const duration = until - start
  if (duration <= 0 || duration > maxDuration || received >= until || start - received > 16) return
  if (start <= received) return { start, until }
  return { start: received, until: Math.min(until, received + duration) }
}
