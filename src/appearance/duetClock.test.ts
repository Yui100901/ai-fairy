import { expect, it } from 'vitest'
import { DuetClock, frameAt } from './duetClock'

const long = { first: 41, key: 133, last: 179 }
const short = { first: 0, key: 3, last: 11 }

it('uses trimmed endpoints and gives both performers the same pivot', () => {
  const samples = [-100, 0, 250, 500, 750, 1000, 2000]
  expect(samples.map(t => frameAt(long, t))).toEqual([41, 41, 87, 133, 156, 179, 179])
  expect(samples.map(t => frameAt(short, t))).toEqual([0, 0, 2, 3, 7, 11, 11])
})

it('defers both paints until the slow strip is ready and drops obsolete seeks', async () => {
  const clock = new DuetClock()
  const seen: number[] = []
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  clock.register(async frame => () => seen.push(frame), long)
  clock.register(async frame => {
    await pending
    return () => seen.push(frame)
  }, short)
  const first = clock.seek(0)
  await Promise.resolve()
  await Promise.resolve()
  expect(seen).toEqual([])
  const second = clock.seek(500)
  finish()
  await Promise.all([first, second])
  expect(seen).toEqual([133, 3])
})

it('withdraws an interrupted actor even if a strip arrives later', async () => {
  const clock = new DuetClock()
  const seen: number[] = []
  const dispose = clock.register(async frame => () => seen.push(frame), long)
  const seek = clock.seek(500)
  await Promise.resolve()
  dispose()
  await seek
  expect(seen).toEqual([])
})
