// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { defaults } from '../profiles/model'
import { WorkBoard, type WorkFeed } from './model'
import { readReview, reviewKey, ReviewCursor, writeReview, type Review } from './review'

afterEach(() => localStorage.clear())
const start = new Date(2026, 11, 30, 23, 59, 59).getTime()
const pets = defaults().pets
const board = () => new WorkBoard(start)
function feed(b: WorkBoard, now: number): WorkFeed {
  return { ...b.snapshot(now), runtime: 'codex', generation: 1, source: 'local' }
}

it('counts deduplicated terminal snapshots once, including masked results and corrections, never expiry', () => {
  const cursor = new ReviewCursor()
  let state: Review = { enabled: true, days: [] }
  const b = board()
  function apply(at: number, ...batch: [number, string][]) {
    b.accept(batch.map(([task, kind]) => ({ task, kind, at })), at)
    state = cursor.observe(state, pets, { codex: feed(b, at) }, {}, {}, at)
  }
  apply(start, [1,'busy'], [2,'waiting'], [3,'thinking'])
  apply(start + 30, [1,'done'], [1,'done'])
  apply(start + 30, [1,'failed'])
  apply(start + 50, [1,'done'])
  expect(state.days).toEqual([expect.objectContaining({ done: 0, failed: 1, peak: 3 })])
  apply(start + 1200, [2,'done'])
  apply(start + 2000, [2,'done'])
  apply(start + 80_000)
  expect(state.days).toHaveLength(2)
  expect(state.days[1]).toMatchObject({ done: 1, failed: 0, peak: 1 })
  expect(writeReview(state)).toBe(true)
  expect(readReview(start + 81_000)).toEqual(state)
  const boundary = new Date(2027, 0, 29, 12).getTime()
  expect(readReview(boundary).days).toEqual([state.days[1]])
  expect(readReview(boundary + 86_400_000).days).toEqual([])
})

it('never backfills a paused or cleared interval, excludes simulation and coalesces one shared snapshot', () => {
  const cursor = new ReviewCursor()
  const b = board()
  const owners = pets.map(p => ({ ...p, runtime: 'codex' as const }))
  let state: Review = {enabled:false, days:[]}
  for (let i = 0; i < 5; i++) {
    const at = start + i
    b.accept([{ task: i + 1, kind:'done', at }], at)
    const shared = feed(b, at)
    state = cursor.observe({ ...state, enabled: i !== 0 && i !== 2 }, owners,
      { codex: shared, antigravity: shared }, {}, {}, at)
    if (i === 0) expect(state.days).toHaveLength(0)
    if (i === 3) {
      expect(state.days).toEqual([expect.objectContaining({ done: 2 })])
      state = cursor.observe({ ...state, days: [] }, owners, { codex: shared, antigravity: shared }, {}, {}, at)
      expect(state.days).toHaveLength(0)
    }
  }
  expect(state.days).toEqual([expect.objectContaining({ done: 1 })])
  const demo = { ...feed(b,start+20),source:'simulation' as const }
  expect(new ReviewCursor().observe({ enabled: true, days: [] }, owners, { codex: demo }, {}, {}, start + 20).days).toEqual([])
})

it.each(['disable','delete','runtime','generation','account','disconnect'])('handles %s without carrying another owner’s history', change => {
  const cursor = new ReviewCursor()
  const b = board()
  b.accept([{ task: 47, kind: 'waiting', at: start }],start)
  const state = cursor.observe({ enabled: true, days: [] }, pets, { codex: feed(b,start) }, {}, {}, start)
  const roster = change === 'delete' ? [] : pets.map(p => ({
    ...p, generation: change === 'generation' ? 2 : p.generation,
    runtime: change === 'runtime' ? 'antigravity' as const : p.runtime,
  }))
  const next = cursor.observe(state,roster,{}, { codex: change === 'disconnect' },
    change === 'account' ? { codex: 1 } : {}, start+1)
  expect(next.days).toHaveLength(change === 'disconnect' ? 1 : 0)
})

it('allows only eight primitive fields and never serializes names or raw transport data', () => {
  localStorage.setItem(reviewKey, JSON.stringify([true, ['not-an-id','codex',1,start,start,0,1,0],
    ['codex','codex',1,start,start,0,1,0,'secret']]))
  expect(readReview(start).days).toEqual([])
  const b = board()
  b.accept([{ task: 666, kind: 'done', at: start }],start)
  const data = { ...feed(b,start), payload:'RAW', directory:'/private/session', code:'access-code' }
  const result = new ReviewCursor().observe({enabled:true,days:[]},pets,{codex:data},{},{},start)
  writeReview(result)
  expect(JSON.parse(localStorage.getItem(reviewKey)!)).toEqual([true,['codex','codex',1,start,start,1,0,0]])
})

it('replaces an observed success corrected just after local midnight', () => {
  const cursor = new ReviewCursor()
  const b = board()
  b.accept([{task: 1, kind: 'done', at: start}],start)
  const state = cursor.observe({enabled:true,days:[]},pets,{codex:feed(b,start)},{},{},start)
  b.accept([{task: 1, kind: 'failed', at: start}],start+1200)
  const corrected = cursor.observe(state,pets,{codex:feed(b,start+1200)},{},{},start+1200)
  expect(corrected.days).toEqual([expect.objectContaining({done:0,failed:1})])
})
