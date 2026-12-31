import { expect, it } from 'vitest'
import { WorkBoard } from './model'

const t = 1_800_000_000_000
const signal = (task: number, dt: number, kind: string) => ({ task, at: t + dt, kind })

it('waits before busy, thinking and terminal cues and expires suppressed completions', () => {
  const board = new WorkBoard(t)
  board.accept([signal(1, 0, 'thinking'), signal(2, 10, 'busy'), signal(3, 20, 'waiting')], t + 20)
  expect(board.current(t + 20).phase).toBe('waiting')
  board.accept([signal(1, 30, 'done'), signal(3, 40, 'end')], t + 40)
  expect(board.current(t + 40).phase).toBe('busy')
  board.accept([signal(2, 6000, 'end')], t + 6000)
  expect(board.current(t + 6000).phase).toBeUndefined()
})

it('resolves timestamps independent of enumeration order and gives failures priority on ties', () => {
  const batch = [signal(1, 1, 'waiting'), signal(1, 3, 'failed'), signal(1, 3, 'done'), signal(1, 2, 'busy')]
  for (const events of [batch, [...batch].reverse()]) {
    const board = new WorkBoard(t)
    board.accept(events, t + 4)
    expect(board.current(t + 4)).toEqual({ phase: 'failed', expires: t + 4503 })
    expect(board.accept([signal(1, 3, 'failed'), signal(1, 2, 'done')], t + 50)).toBe(false)
    expect(board.current(t + 4503).phase).toBeUndefined()
    expect(board.accept([signal(1, 4505, 'busy'), signal(1, 1, 'begin')], t + 4510)).toBe(false)
    expect(board.accept([signal(1, 4512, 'begin')], t + 4512)).toBe(true)
    expect(board.current(t + 4512).phase).toBe('thinking')
  }
})

it('uses event time, rejects prior activations and does not replay stale terminals', () => {
  const board = new WorkBoard(t)
  expect(board.accept([signal(1, -1, 'thinking'), signal(1, 200, 'busy')], t + 5)).toBe(false)
  board.accept([signal(1, 0, 'waiting')], t + 59_999)
  expect(board.current(t + 59_999).phase).toBe('waiting')
  expect(board.current(t + 60_000).phase).toBeUndefined()
  expect(board.accept([signal(1, 0, 'waiting')], t + 60_001)).toBe(false)
  board.accept([signal(1, 50_000, 'failed')], t + 60_001)
  expect(board.current(t + 60_001).phase).toBeUndefined()
})

it('rejects unknown fields, nonnumeric identifiers, stale sequences and approval attempts', () => {
  const board = new WorkBoard(t)
  const valid = signal(1, 0, 'busy')
  expect(board.accept([null, { ...valid, text: 'ignored' }, { ...valid, task: 'not-a-number' },
    { ...valid, path: 'ignored' }, signal(0, 0, 'busy'), signal(1, 0, 'approve'),
    { ...valid, at: Infinity }], t)).toBe(false)
  expect(board.current(t).phase).toBeUndefined()
})

it('invites a listener only for a newly accepted visible terminal, once', () => {
  const board = new WorkBoard(t)
  board.accept([signal(1, 0, 'done'), signal(2, 1, 'waiting')], t + 1)
  board.accept([signal(2, 2, 'end')], t + 2)
  expect(board.current(t + 2).phase).toBe('done')
  expect(board.takeResult('done', t + 2)).toBe(false)
  board.accept([signal(3, 3, 'failed')], t + 3)
  expect(board.takeResult('failed', t + 3)).toBe(true)
  expect(board.takeResult('failed', t + 3)).toBe(false)
  board.accept([signal(3, 3, 'failed')], t + 4)
  expect(board.takeResult('failed', t + 4)).toBe(false)
})

it('corrects a tied result across polls without reissuing the terminal edge', () => {
  const board = new WorkBoard(t)
  board.accept([signal(1, 0, 'done')], t)
  expect(board.takeResultAt('done', t)).toBe(t)
  board.accept([signal(1, 0, 'failed')], t + 20)
  expect(board.current(t + 20).phase).toBe('failed')
  expect(board.takeResultAt('failed', t + 20)).toBeUndefined()
  board.accept([signal(1, 100, 'begin'), signal(1, 200, 'failed'), signal(1, 200, 'done')], t + 200)
  expect(board.takeResultAt('failed', t + 200)).toBe(t + 200)
})

it('does not announce a masked result when waiting expires without another batch', () => {
  const board = new WorkBoard(t)
  board.accept([signal(1, 0, 'waiting')], t)
  board.accept([signal(2, 59_000, 'done')], t + 59_000)
  expect(board.current(t + 59_000).phase).toBe('waiting')
  expect(board.current(t + 60_000).phase).toBe('done')
  expect(board.takeResult('done', t + 60_000)).toBe(false)
})

it('emits one phase per task transition, independently of leases, detail and tier', () => {
  const board = new WorkBoard(t)
  board.accept([signal(1,0,'begin')],t)
  expect(board.takePhases()).toEqual(['thinking'])
  expect(board.takePhases()).toEqual([])
  for (let i=1; i<=20; i++) {
    board.accept([signal(1,i,'thinking')],t+i)
    expect(board.takePhases()).toEqual([])
  }
  board.accept([signal(2,21,'begin'),signal(1,22,'busy')],t+23)
  expect(board.takePhases()).toEqual(['thinking','busy'])
  board.accept([signal(1,30,'testing'),signal(1,31,'compacting')],t+31)
  expect(board.takePhases()).toEqual([])
  board.accept([signal(1,42,'waiting'),signal(1,43,'failed')],t+44)
  expect(board.takePhases()).toEqual(['waiting','failed'])
  board.accept([signal(1,41,'waiting'),signal(1,47,'done')],t+47)
  expect(board.takePhases()).toEqual([])
  board.accept([signal(1,61,'begin')],t+61)
  expect(board.takePhases()).toEqual(['thinking'])
  board.accept([signal(1,63,'done'),signal(1,63,'failed')],t+63)
  expect(board.takePhases()).toEqual(['failed'])
  board.accept([signal(1,70,'begin')],t+4000)
  expect(board.takePhases()).toEqual([])
  expect(board.current(t+4000).phase).toBe('thinking')
})
