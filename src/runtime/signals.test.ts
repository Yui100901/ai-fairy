import { expect, it } from 'vitest'
import { localSignal } from './signals'

it('allows only anonymous events and keeps the source time of a late work result', () => {
  const work = localSignal('pet-a', 'work.phase')
  expect(work.instant(100, 3099)).toEqual({
    eventId: 'work.phase/1', source: 'work', name: 'work.phase', petId: 'pet-a',
    member: 0, at: 100, expires: 3100, phase: 'instant',
  })
  expect(work.instant(100, 3100)).toBeUndefined()
  expect(work.instant(101, 100)).toBeUndefined()
})

it('renews one typing lease without a second start and discards expired or withdrawn signals', () => {
  const typing = localSignal('pet-a', 'attention.typing')
  const first = typing.extend(200, 1050)!
  expect(first.phase).toBe('start')
  expect(typing.extend(600, 1450)).toMatchObject({ phase: 'renew', eventId: first.eventId })
  expect(typing.live(1050)?.expires).toBe(1450)
  expect(typing.live(1450)).toBeUndefined()
  expect(typing.extend(1600, 2450)?.eventId).not.toBe(first.eventId)
  typing.end(1800)
  expect(typing.live(1850)).toBeUndefined()
  expect(typing.extend(2000, 62001)).toBeUndefined()
})
