import { expect, it } from 'vitest'
import { env } from 'node:process'
import type { Settings } from '../social/model'
import { cards, decode, due, edit, fresh, occurrence, permitted, record, valid, type Plan } from './clock'

const at = (date: string) => new Date(date).getTime()
const plan = (diff: Partial<Plan> = {}): Plan => ({ ...fresh('codex', at('2024-01-01T00:00')),
  id: 'one', message: '来接纸团', kind: 'daily', ...diff })
function zone<T>(name: string, run: () => T) {
  const saved = env.TZ
  try { env.TZ = name; return run() }
  finally { if (saved === undefined) delete env.TZ; else env.TZ = saved }
}
it('uses the first valid wall minute, the first repeated hour, and an absolute countdown', () => {
  zone('America/New_York', () => {
    const spring = at('2024-03-10T01:59:00-05:00')
    expect(occurrence(plan({ time: '02:30' }), spring, true)?.at).toBe(at('2024-03-10T03:00:00-04:00'))
    expect(occurrence(plan({ kind: 'delay', minutes: 31, since: spring }), spring, true)?.at).toBe(at('2024-03-10T03:30:00-04:00'))
    const autumn = at('2024-11-03T01:45:00-05:00')
    expect(occurrence(plan({ time: '01:30' }), autumn, false)?.at).toBe(at('2024-11-03T01:30:00-04:00'))
  })
})
it('does not replay across a timezone change, restart, repeated hour or backward clock', () => {
  const book = { plans: [plan()] }
  const saved = zone('Asia/Shanghai', () => {
    const now = at('2025-01-01T09:01')
    const item = due(book, now)[0]!
    expect(item.expired).toBe(false)
    return JSON.stringify(record(book, item, now))
  })
  zone('America/New_York', () => {
    expect(due(decode(saved), at('2025-01-01T09:03'))).toEqual([])
    expect(due(decode(saved), at('2024-12-31T09:01'))).toEqual([])
    expect(due(decode(saved), at('2025-01-02T09:01'))).toHaveLength(1)
  })
})
it('handles leap day, New Year, weekly recurrence, rescheduling and deletion', () => {
  const now = at('2024-12-31T23:58')
  expect(occurrence(plan({ kind: 'birthday', date: '2024-02-29' }), now, true)?.stamp).toBe('2028-02-29T09:00')
  expect(occurrence(plan({ kind: 'holiday', date: '2021-01-01' }), now, true)?.stamp).toBe('2025-01-01T09:00')
  expect(occurrence(plan({ kind: 'weekly', weekday: 2 }), now, true)?.stamp).toBe('2025-01-07T09:00')
  const book = edit({ plans: [plan()] }, 'one', plan({ kind: 'once', date: '2025-02-21' }))
  expect(due(book, now)).toEqual([])
  expect(edit(book, 'one').plans).toEqual([])
})
it('combines misses without replay, respects skip and persists cooldown independently', () => {
  const now = at('2025-01-02T10:00')
  const book = { plans: [plan(), plan({ id: 'two', time: '08:00' }), plan({ id: 'three', time: '09:55', digest: false })] }
  const handled = [0, 1, 2].reduce((b) => record(b, due(b, now)[0]!, now), decode(JSON.stringify(book)))
  expect(handled.missed?.id).toBe('one')
  expect(due(handled, now)).toEqual([])
  const early = at('2025-01-02T09:01')
  const single = { plans: [plan()] }
  expect(record(single, due(single, early)[0]!, early).cooldown).toBe(early + 15000)
})
it('only uses a permitted first cooperation card, independent of actor order', () => {
  const p = plan({ kind: 'bond', partner: 'other', event: 'paper' })
  const settings = { storage: true, config: { memory: true }, pairs: [{ a: 'other', b: 'codex', paused: false,
    cards: [{ event: 'paper', day: 20241001, reversed: true }] }] } as Settings
  const now = at('2025-10-01T09:00')
  const a = occurrence(p, now, false, settings)
  expect(a?.at).toBe(now)
  expect(occurrence({ ...p, partner: 'codex', target: 'other' }, now, false, settings)?.key).toBe(a?.key)
  expect(occurrence(p, at('2024-10-01T09:00'), false, settings)).toBeUndefined()
  settings.config.memory = false
  expect(permitted(p, settings)).toBe(false)
  settings.config.memory = true
  settings.pairs[0]!.paused = true
  expect(cards(settings, p.target)).toEqual([])
  settings.pairs = []
  expect(due({ plans: [p] }, now, settings)).toEqual([])
})
it('rejects another recipient, invalid dates, invalid actions and malformed or duplicate plans', () => {
  const p = plan()
  expect(valid(p, 'codex')).toBe(true)
  expect(valid(p, 'other')).toBe(false)
  expect(valid(plan({ date: '2025-02-29' }))).toBe(false)
  expect(valid(plan({ action: '__proto__' }))).toBe(false)
  expect(() => decode(JSON.stringify({ plans: [p, p] }))).toThrow()
  expect(() => decode(JSON.stringify({ plans: [p] }), 'other')).toThrow()
})
