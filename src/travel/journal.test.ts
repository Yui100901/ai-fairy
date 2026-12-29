// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { choosePlace, places, updateJournal, type Duo, type Order } from './journal'

const duo: Duo = ['codex', 'antigravity']
const owners = duo.map(id => ({ id, enabled: true }))
const start = { type: 'start', duo, lunch: 1, minutes: 1 } as const
const refresh = { type: 'refresh' } as const
const run = (order: Order, now = 1000) => updateJournal(localStorage, owners, order, now, () => 0)

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('makes the lunch matter and quarters the weight of recently visited places', () => {
  expect(choosePlace(0, [], .2)).toBe(0)
  expect(choosePlace(1, [], .2)).toBe(2)
  const { book } = run(start)
  expect(book.active?.place).toBe(0)
  const { cards } = run(refresh, 61_000).book
  expect(choosePlace(0, cards, .2)).toBe(1)
  const weighted = (lunch: number) => Array.from({ length: 310 }, (_, i) =>
    choosePlace(lunch, cards, (i + .5) / 310))
  expect(weighted(0).filter(i => i === 0)).toHaveLength(30)
  expect(weighted(0).filter(i => i === 1)).toHaveLength(120)
  expect(new Set(weighted(2)).size).toBe(places.length)
})

it('rejects aliases of the same original, disabled or absent partners, invalid input and overlapping trips', () => {
  for (const duo of [['codex', 'codex'], ['codex', 'dsh'], ['codex', 'invalid']] satisfies Duo[]) {
    expect(run({ ...start, duo }).error).toBeTruthy()
  }
  expect(updateJournal(localStorage, owners.map(p => ({ ...p, enabled: false })), start).error).toBeTruthy()
  expect(run({ ...start, lunch: -1 }).error).toBeTruthy()
  expect(run({ ...start, minutes: 90 }).error).toBeTruthy()
  expect(localStorage.length).toBe(0)
  const active = run(start).book.active!
  expect(run(start).error).toBeTruthy()
  expect(run(refresh).book.active).toEqual(active)
})

it('recovers after restart, commits a postcard only once and rejects stale completion and visit callbacks', () => {
  const trip = run(start).book.active!
  const finish = { type: 'return', id: trip.id } as const
  const gift = { type: 'visit', id: trip.id } as const
  expect(run(refresh, 60_999).book.active).toEqual(trip)
  const card = run(refresh, 61_100).book.cards[0]!
  expect(card.returned).toBe(61_000)
  expect(run(finish, 61_200).book.cards).toEqual([card])
  expect(run(gift, 62_000).visit?.visited).toBe(true)
  expect(run(gift, 63_000).visit).toBeUndefined()
  const next = run(start, 64_000).book.active!
  expect(run(finish, 65_000).book.active).toEqual(next)
  expect(run({ type: 'return', id: next.id }, 65_000).book.cards[0]!.returned).toBe(65_000)
  expect(run(refresh, 140_000).book.cards).toHaveLength(2)
})

it('prunes removed identities, retains disabled originals and never needs a name or model to recover', () => {
  run(start)
  run(start, 70_000)
  const off = owners.map(p => ({ ...p, enabled: false }))
  const { book } = updateJournal(localStorage, off, refresh, 71_000)
  expect(book.active).toBeTruthy()
  expect(book.cards).toHaveLength(1)
  expect(updateJournal(localStorage, off.slice(0, 1), refresh).book).toEqual({ cards: [] })
  expect(localStorage.length).toBe(0)
})

it('caps the journal, fails closed on malformed storage, and retries interrupted writes without duplication', () => {
  for (let n = 0; n < 26; n++) run(start, 60_000 * n)
  const key = localStorage.key(0)!
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('full') })
  expect(() => run(refresh, 2_000_000)).toThrow()
  write.mockRestore()
  const { cards } = run(refresh, 2_000_000).book
  expect(cards).toHaveLength(24)
  expect(new Set(cards.map(c => c.id)).size).toBe(24)
  localStorage.setItem(key, JSON.stringify({ cards: [null] }))
  expect(() => run(refresh)).toThrow()
  run({ type: 'clear' })
  expect(localStorage.length).toBe(0)
})
