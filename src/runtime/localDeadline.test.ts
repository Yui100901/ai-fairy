import { expect, it } from 'vitest'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import { localDeadline } from './localDeadline'

const now = 1_700_000_000_000
it.each(localDeadlineCases)('bounds the local lifetime for a sender offset of %i ms', (delta, accepted) => {
  for (const max of [1200, 3000, 9000, 15_000, 90_000]) {
    const start = now + delta
    const effective = Math.min(start, now)
    expect(localDeadline(start, start + max, now, max)).toEqual(
      accepted ? { start: effective, until: effective + max } : undefined)
  }
})

it('preserves shorter lifetimes and never revives an expired message', () => {
  expect(localDeadline(now + 16, now + 17, now, 1200)).toEqual({ start: now, until: now + 1 })
  expect(localDeadline(now - 1199, now + 1, now, 1200)).toEqual({ start: now - 1199, until: now + 1 })
  expect(localDeadline(now - 1200, now, now, 1200)).toBeUndefined()
  expect(localDeadline(now - 1200, now - 1, now, 1200)).toBeUndefined()
})

it.each([
  [undefined, 101, 100, 1], ['100', 101, 100, 1], [100, null, 100, 1],
  [100.5, 101, 100, 1], [100, 101.5, 100, 2], [100, 101, NaN, 1],
  [100, 101, 100, Infinity], [100, 101, 100, 0], [100, 102, 100, 1],
  [101, 101, 100, 1], [102, 101, 100, 1],
  [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER, 1],
] as const)('rejects invalid input (%s, %s, %s, %s)', (start, until, received, max) => {
  expect(localDeadline(start, until, received, max)).toBeUndefined()
})
