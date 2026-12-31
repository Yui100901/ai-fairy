import { expect, it } from 'vitest'
import { inbox, opportunity } from './opportunity'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import { windowTouch } from './windowTouch'

const e = opportunity('clock', 'pet.idle', 'pet-a', 0, 'idle-1', 100)
it('checks freshness, source and member before advancing the shared opportunity', () => {
  const input = inbox('pet-a')
  expect(input.receive(e, 101, false)).toBe(false)
  expect(input.receive({ ...e, source: 'work' }, 101, true)).toBe(false)
  expect(input.receive({ ...e, member: -1 }, 101, true)).toBe(false)
  expect(input.receive(e, 99, true)).toBe(false)
  expect(input.receive(e, e.expires, true)).toBe(false)
  expect(input.receive(e, 101, true)).toBe(true)
  expect(input.receive({ ...e, member: 1 }, 101, true)).toBe(false)
  expect(input.receive({ ...e, petId: 'pet-b' }, 101, true)).toBe(false)
  expect(inbox('pet-b').receive({ ...e, petId: 'pet-b' }, 102, true)).toBe(true)
})

it('renews or ends an authorized lease without a second chance and expires by the owner clock', () => {
  const input = inbox('pet-a')
  const signal = opportunity('work', 'work.phase', 'pet-a', 1, 'work-1', 500, 1000, 'start')
  expect(input.receive(signal, 499, true)).toBe(false)
  expect(input.receive(signal, 500, true)).toBe(true)
  expect(input.receive({ ...signal, phase: 'renew', at: 601, expires: 2000 }, 600, true)).toBe(false)
  expect(input.live()).toEqual([signal])
  expect(input.receive({ ...signal, phase: 'renew', at: 600, expires: 1300 }, 600, true)).toBe(false)
  expect(input.expire(1100)).toEqual([])
  expect(input.receive({ ...signal, phase: 'end', member: 0, at: 1100, expires: 1200 }, 1100, true)).toBe(false)
  expect(input.live()).toHaveLength(1)
  expect(input.expire(1300)).toHaveLength(1)
  expect(input.live()).toEqual([])
  const second = { ...signal, eventId: 'work-2', at: 2000, expires: 2300 }
  expect(input.receive(second, 2000, true)).toBe(true)
  expect(input.receive({ ...second, phase: 'end' }, 2100, true)).toBe(false)
  expect(input.live()).toEqual([])
})

const owner = { id: 'pet-a', revision: 3 }
const touchNow = 10_000
for (const [message, ttl] of [
  [{ type: 'gesture', scene: 'head', stage: 'head', hotspot: 'ear' }, 3000],
  [{ type: 'interaction', stage: 'body', hotspot: 'tail', round: 1 }, 1200],
] as const) {
  const fact = { ...message, eventId: 'click', member: 0, at: touchNow, expires: touchNow + ttl }
  it.each(localDeadlineCases)(message.stage + ' validates a window timestamp offset of %i ms once', (delta, accepted) => {
    const raw = Object.freeze({ ...fact, at: fact.at + delta, expires: fact.expires + delta })
    const result = windowTouch(owner, raw, touchNow)
    if (typeof result === 'string') {
      expect(accepted).toBe(false)
      expect(result).toBe('future')
      return
    }
    expect(accepted).toBe(true)
    const { event } = result
    expect(event).toMatchObject({ at: Math.min(raw.at, touchNow), expires: Math.min(raw.expires, touchNow + ttl),
      phase: 'instant', source: 'window', eventId: raw.eventId })
    const input = inbox(owner.id)
    expect(input.receive(event, touchNow, true)).toBe(true)
    expect(input.receive(event, touchNow + 1, true)).toBe(false)
    expect(inbox(owner.id).receive(event, event.expires, true)).toBe(false)
    expect(inbox(owner.id).receive(event, touchNow, false)).toBe(false)
  })
  it(message.stage + ' rejects invalid or unbound input before consuming an opportunity', () => {
    expect(windowTouch(owner, { ...fact, at: touchNow - ttl, expires: touchNow }, touchNow)).toBe('expired')
    for (const patch of [
      { member: -1 }, { member: 1 }, { member: 0.5 }, { petId: 'elsewhere' }, { revision: 2 },
      { eventId: '' }, { stage: undefined }, { stage: 'collision' }, { hotspot: 'illegal key' },
      { type: 'other' }, { source: 'clock' }, { name: 'pet.idle' },
      ...['start', 'renew', 'end'].map(phase => ({ phase })),
      { at: undefined }, { expires: undefined }, { at: NaN }, { expires: Infinity },
      { at: touchNow + 0.5 }, { expires: Number.MAX_SAFE_INTEGER + 1 }, { expires: touchNow },
      { expires: touchNow - 1 }, { expires: touchNow + ttl + 1 },
      ...(message.stage === 'body' ? [{ round: undefined }, { round: -1 }, { round: 0.5 }] : []),
    ]) expect(windowTouch(owner, { ...fact, ...patch }, touchNow)).toBe('invalid')
  })
}
