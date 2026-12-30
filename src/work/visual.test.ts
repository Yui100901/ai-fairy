// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { WorkBoard } from './model'
import { cueFor, readMapping, saveMapping, selectCue, validCue, withCue } from './visual'

afterEach(() => localStorage.clear())

it('projects 0, 1, 2, 3+, 1, 0 on the same board without including terminal tasks or inferring children', () => {
  const board = new WorkBoard(10)
  const apply = (at: number, ...events: [number, string][]) => {
    board.accept(events.map(([task, kind]) => ({ task, at, kind })), at)
    return board.snapshot(at)
  }
  expect(apply(10).tier).toBe(0)
  expect(apply(11, [1, 'busy']).tier).toBe(1)
  expect(apply(12, [1, 'busy'], [2, 'thinking']).tier).toBe(2)
  const three = apply(13, [3, 'busy'])
  expect(three.detail).toBeUndefined()
  expect(cueFor(three, {})).toEqual({ slot: 'group', atom: 'playing' })
  expect(apply(14, [1, 'done'], [2, 'failed'])).toMatchObject({ active: 1, tier: 1, phase: 'busy' })
  expect(apply(15, [3, 'end'])).toMatchObject({ active: 0, phase: 'failed', results: { done: 1, failed: 1 } })
  expect(board.snapshot(4514).phase).toBeUndefined()
  expect(board.snapshot(60016).active).toBe(0)
})

it('uses the winning explicit event only and serializes no identifying event fields', () => {
  const board = new WorkBoard(100)
  board.accept([{ task: 321, kind: 'assisting', at: 100 }], 100)
  const snap = board.snapshot(100)
  expect(Object.keys(snap).sort()).toEqual(['active', 'counts', 'detail', 'expires', 'phase', 'results', 'tier', 'updated'])
  expect(JSON.stringify(snap)).not.toContain('321')
  expect(cueFor(snap, {})?.slot).toBe('assisting')
  board.accept([{ task: 1, kind: 'waiting', at: 101 }], 101)
  expect(board.snapshot(101)).toMatchObject({ phase: 'waiting', detail: undefined })
  board.accept([{ task: 1, kind: 'done', at: 102 }, { task: 321, kind: 'busy', at: 102 }], 102)
  expect(board.snapshot(102).detail).toBeUndefined()
  board.accept([{ task: 1, kind: 'failed', at: 102 }], 103)
  expect(board.snapshot(103).results).toEqual({ done: 0, failed: 1 })
})

it.each([
  [1, 'moving'], [2, 'tired'], [3, 'sleep'],
] as const)('uses the tier override for %i tasks when the latest activity has no override', (count, atom) => {
  const board = new WorkBoard(100)
  for (let i = 1; i <= count; i++) {
    board.accept([{ task: i, kind: i === count ? 'testing' : 'busy', at: 100 + i }], 100 + i)
  }
  const state = board.snapshot(100 + count)
  const prefs = { single: 'moving', double: 'tired', group: 'sleep', busy: 'happy' } as const
  expect(cueFor(state, prefs)).toEqual({ slot: 'testing', atom })
  expect(cueFor(state, { ...prefs, testing: 'restored' })).toEqual({ slot: 'testing', atom: 'restored' })
  expect(cueFor(state, { busy: 'happy' })).toEqual({ slot: 'testing', atom: 'happy' })
  expect(cueFor(state, {})).toEqual({ slot: 'testing', atom: 'listening' })
  expect(selectCue('waiting', count, undefined, prefs)).toBeUndefined()
})

it('keeps local mapping isolated and degrades to built-in bodies', () => {
  saveMapping('a', { busy: 'happy', double: 'tired', testing: 'moving' })
  const prefs = readMapping('a')
  expect(selectCue('busy', 2, 'testing', prefs)?.atom).toBe('moving')
  expect(selectCue('busy', 2, undefined, prefs)?.atom).toBe('tired')
  expect(selectCue('busy', 3, undefined, prefs)?.atom).toBe('happy')
  expect(readMapping('b')).toEqual({})
  saveMapping('a', {})
  expect(readMapping('a')).toEqual({})
  expect(validCue({ slot: 'single', atom: 'external' })).toBe(false)
  expect(withCue({ action: 'idle', message: '忙碌' }, selectCue('busy', 2, undefined, {}))).toMatchObject({ action: 'listening', message: '忙碌 · 两项并行' })
})
