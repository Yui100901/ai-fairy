import { expect, it } from 'vitest'
import { inbox, opportunity } from './opportunity'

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
  expect(input.receive(signal, 500, true)).toBe(true)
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
