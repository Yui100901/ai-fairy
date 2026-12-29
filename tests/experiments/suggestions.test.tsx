// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Suggestions } from './Suggestions'
import { change, decide, finish, initial, recall, samples, start, type Owner, type SampleId } from './suggestionsEngine'

const request = vi.fn(() => { throw new Error('unexpected external request') })
beforeEach(() => {
  request.mockClear()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('XMLHttpRequest', request)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(request).not.toHaveBeenCalled()
})

const enabled = (owner: Owner = 'white') => change(change(initial(owner), 'memory'), 'suggestions')
function replay(state: ReturnType<typeof initial>, sample: SampleId) {
  const started = start(state, sample)
  return started.pending ? finish(started, started.pending) : started
}
function tea() {
  const state = replay(enabled(), 'drink')
  return decide(state, state.candidate!.ticket, 'confirm', '无糖茶')
}

it('measures candidate hits, misses, false positives and writes before confirmation using synthetic labels', () => {
  const expected: Partial<Record<SampleId, string>> = {
    drink: '无糖茶', name: '队长', correction: '热可可', choice: '茉莉茶',
  }
  const hits: string[] = [], missed: string[] = [], wrong: string[] = []
  for (const sample of Object.keys(samples) as SampleId[]) {
    const original = sample === 'variant' || sample === 'correction' ? tea() : enabled()
    const result = replay(original, sample)
    expect(recall(result)).toEqual(recall(original))
    const candidate = result.candidate
    if (candidate) {
      if (candidate.value === expected[sample]) hits.push(sample)
      else wrong.push(sample)
      expect(candidate.source).toBe(samples[sample].user)
      expect(candidate.reason).toBeTruthy()
      expect(recall(decide(result, candidate.ticket, 'ignore', ''))).toEqual(recall(original))
    } else if (expected[sample]) missed.push(sample)
  }
  expect(hits).toEqual(['drink', 'name', 'correction'])
  expect(missed).toEqual(['choice'])
  expect(wrong).toEqual([])
})

it('requires explicit confirmation and replacement, allows edits and undo, and suppresses duplicates', () => {
  const first = tea()
  expect(replay(first, 'variant').candidate).toBeUndefined()
  const correction = replay(first, 'correction')
  const ticket = correction.candidate!.ticket
  expect(decide(correction, ticket, 'confirm', '热可可')).toBe(correction)
  expect(decide(correction, ticket, 'replace', '口令甲')).toBe(correction)
  const replaced = decide(correction, ticket, 'replace', '柠檬水')
  expect(recall(replaced)).toEqual({ 饮品: '柠檬水' })
  expect(recall(change(replaced, 'undo'))).toEqual({ 饮品: '无糖茶' })
  expect(decide(replaced, ticket, 'replace', '热可可')).toBe(replaced)
})

it('rejects queued or reviewed work for another owner even at the same service and revision', () => {
  const a = start(enabled('white'), 'drink')
  const b = start(enabled('star'), 'drink')
  expect(finish(b, a.pending!)).toBe(b)
  const own = finish(b, b.pending!)
  expect(decide(own, a.pending!, 'confirm', '无糖茶')).toBe(own)
  expect(recall(own)).toEqual({})
})

it.each(['memory', 'suggestions', 'undo', '饮品', 'clear', 'cancel', 'switch'] as const)(
  'retires delayed extraction and review after %s', event => {
    const pending = start(tea(), 'correction')
    const reviewed = finish(pending, pending.pending!)
    for (const before of [pending, reviewed]) {
      let current = change(before, event)
      if (event === 'switch' || event === 'memory') current = change(current, event)
      if (!current.suggestions) current = change(current, 'suggestions')
      current = start(current, 'correction')
      expect(finish(current, pending.pending!)).toBe(current)
      const now = finish(current, current.pending!)
      expect(decide(now, pending.pending!, 'replace', '热可可')).toBe(now)
      expect(decide(now, pending.pending!, 'confirm', '热可可')).toBe(now)
      if (event !== 'memory' && event !== 'suggestions' && event !== 'cancel') expect(recall(now)).toEqual({})
    }
  },
)

it('does not schedule work by default, on incomplete, demo or retried turns', () => {
  expect(start(initial('white'), 'drink').pending).toBeUndefined()
  expect(start(change(initial('star'), 'memory'), 'drink').pending).toBeUndefined()
  for (const sample of ['demo', 'truncated', 'cancelled', 'retry', 'failed'] as const) {
    expect(start(enabled(), sample).pending).toBeUndefined()
  }
})

it('starts disabled for each owner and keeps an unconfirmed suggestion out of recall', () => {
  vi.useFakeTimers()
  render(<Suggestions />)
  const click = (name: string) => fireEvent.click(screen.getByText(name))
  const replayTurn = () => {
    click('回放本轮')
    act(() => vi.advanceTimersByTime(500))
  }
  click('启用本页记忆')
  click('开启这只精灵的本地建议')
  replayTurn()
  expect(screen.getByText('暂无可召回事实。')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('编辑候选'), { target: { value: '柠檬水' } })
  click('确认记住')
  expect(screen.getByText('饮品 · 柠檬水')).toBeTruthy()
  click('星星')
  expect((screen.getByLabelText('启用本页记忆') as HTMLInputElement).checked).toBe(false)
  expect(screen.queryByText('饮品 · 柠檬水')).toBeNull()
  click('小白')
  replayTurn()
  click('忽略')
  expect(screen.getByText('饮品 · 柠檬水')).toBeTruthy()
  click('回放本轮')
  click('删除饮品')
  act(() => vi.advanceTimersByTime(600))
  expect(screen.queryByText('确认记住')).toBeNull()
  expect(screen.getByText('暂无可召回事实。')).toBeTruthy()
})

it('records local rule-engine time without network, rendering or simulated UI delay', () => {
  const prepared = (Object.keys(samples) as SampleId[]).map(sample => ({
    state: sample === 'variant' || sample === 'correction' ? tea() : enabled(), sample,
  }))
  const batches: number[] = []
  let candidates = 0
  for (let i = 0; i < 110; i++) {
    const t0 = performance.now()
    for (let j = 0; j < 10; j++) {
      for (const { state, sample } of prepared) {
        if (replay(state, sample).candidate) candidates++
      }
    }
    if (i >= 10) batches.push((performance.now() - t0) * 1000 / (prepared.length * 10))
  }
  batches.sort((a, b) => a - b)
  expect(candidates).toBe(3300)
  console.info('local rules, microseconds per turn (batch means)', {
    measuredTurns: prepared.length * 1000, median: batches[49], p95: batches[94], requests: request.mock.calls.length,
  })
})
