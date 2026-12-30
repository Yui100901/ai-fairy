import type { Timing } from './atomic'
import type { Cut } from './duetClock'

// Only relative playback metadata crosses the channel. Asset lookup and
// candidate validation remain local to the selected, authorized appearance.
export interface DemoTime extends Timing {
  offset: number
  sent: number
  paused: boolean
  cut?: Cut
  index?: number
  clip?: number
}
export function validDemoTime(time: DemoTime) {
  const { durationMs, offset, sent, paused, cut, index, clip, markers } = time
  return Number.isFinite(durationMs) && durationMs > 0 && durationMs <= 3_600_000 &&
    Number.isFinite(offset) && offset >= 0 && offset <= durationMs &&
    Number.isFinite(sent) && typeof paused === 'boolean' &&
    ([index, clip].every(n => n === undefined || Number.isSafeInteger(n) && n >= 0)) &&
    (!cut || [cut.first, cut.key, cut.last].every(Number.isSafeInteger) &&
      cut.first >= 0 && cut.first <= cut.key && cut.key <= cut.last) &&
    Array.isArray(markers) && markers.length <= 256 &&
    markers.every(m => m && typeof m.id === 'string' && Number.isFinite(m.atMs))
}

export function demoElapsed(time: DemoTime) {
  return Math.min(time.durationMs - .001, time.offset + (time.paused ? 0 : Math.max(0, Date.now() - time.sent)))
}
