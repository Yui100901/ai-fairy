import { describe, expect, it, vi } from 'vitest'
import { MockClock, replay, type ProcessSample, type Step, type Target } from './support/replay'

const a: Target = { petId: 'white', runtime: 'codex', account: 'A', session: 's1', generation: 1 }
const b: Target = { petId: 'star', runtime: 'antigravity', account: 'B', session: 's2', generation: 1 }

function twice(script: readonly Step[]) {
  const fetch = vi.fn(() => { throw new Error('Offline replay attempted a network call') })
  vi.stubGlobal('fetch', fetch)
  try {
    const first = replay(script)
    expect(replay(script)).toEqual(first)
    expect(fetch).not.toHaveBeenCalled()
    return first
  } finally {
    vi.unstubAllGlobals()
  }
}

describe('F04 offline replay', () => {
  it('ignores helpers, follows one pet per app and cancels departure on reopen', () => {
    const one: ProcessSample = { petId: a.petId, pid: 1, role: 'app' }
    const two = { ...one, pid: 2 }
    const star = { ...one, petId: b.petId, pid: 3 }
    const noise: ProcessSample[] = [
      { ...one, pid: 4, role: 'helper' },
      { ...star, pid: 5, role: 'updater' },
      { ...one, pid: 6, role: 'managed-cli' },
    ]
    expect(twice([
      { at: 0, type: 'scan', processes: noise },
      { at: 5_000, type: 'scan', processes: [one, two, star] },
      { at: 10_000, type: 'scan', processes: [two, star] },
      { at: 15_000, type: 'scan', processes: noise },
      { at: 20_000, type: 'scan', processes: [one] },
      { at: 25_000, type: 'scan', processes: [] },
      { at: 40_000, type: 'tick' },
    ])).toEqual([
      { at: 5_000, type: 'show', petId: a.petId },
      { at: 5_000, type: 'show', petId: b.petId },
      { at: 30_000, type: 'hide', petId: b.petId },
      { at: 40_000, type: 'hide', petId: a.petId },
    ])
  })

  it('keeps targets pinned across interleaving and rejects cancelled or late chunks', () => {
    const next = { ...a, generation: 2, account: 'C', session: 's3' }
    const log = twice([
      { at: 0, type: 'send', id: 'a', target: a },
      { at: 1, type: 'send', id: 'b', target: b },
      { at: 2, type: 'send', id: 'duplicate', target: a },
      { at: 3, type: 'chunk', id: 'b', text: 'B1' },
      { at: 4, type: 'chunk', id: 'a', text: 'A1' },
      { at: 5, type: 'cancel', id: 'a' },
      { at: 6, type: 'send', id: 'next', target: next },
      { at: 7, type: 'chunk', id: 'a', text: 'late' },
      { at: 8, type: 'finish', id: 'a' },
      { at: 9, type: 'chunk', id: 'next', text: 'C1' },
      { at: 10, type: 'finish', id: 'next' },
      { at: 11, type: 'chunk', id: 'b', text: 'B2' },
      { at: 12, type: 'finish', id: 'b' },
      { at: 13, type: 'chunk', id: 'b', text: 'late' },
      { at: 100_000, type: 'tick' },
    ])
    expect(log.map(e => e.type)).toEqual([
      'send', 'send', 'chunk', 'chunk', 'cancel', 'send', 'chunk', 'finish', 'chunk', 'finish',
    ])
    expect(log.flatMap(e => e.type === 'chunk' ? [[e.target, e.text]] : []))
      .toEqual([[b, 'B1'], [a, 'A1'], [next, 'C1'], [b, 'B2']])
  })

  it('waits for a pending reply to time out 90 seconds after its last chunk', () => {
    const log = twice([
      { at: 0, type: 'scan', processes: [{ pid: 1, role: 'app', petId: a.petId }] },
      { at: 1, type: 'send', id: 'a', target: a },
      { at: 5_000, type: 'scan', processes: [] },
      { at: 80_000, type: 'chunk', id: 'a', text: 'A' },
      { at: 170_001, type: 'chunk', id: 'a', text: 'late' },
    ])
    expect(log.slice(3)).toEqual([
      { at: 170_000, type: 'timeout', id: 'a', target: a },
      { at: 170_000, type: 'hide', petId: a.petId },
    ])
  })

  it('uses one mock microphone, drops cancelled input and drafts without sending', () => {
    expect(twice([
      { at: 0, type: 'record', id: 'a', target: a },
      { at: 1, type: 'record', id: 'busy', target: b },
      { at: 2, type: 'cancel', id: 'a' },
      { at: 3, type: 'record', id: 'b', target: b },
      { at: 4, type: 'transcript', id: 'a', text: 'late' },
      { at: 5, type: 'transcript', id: 'b', text: '草稿' },
    ])).toEqual([
      { at: 0, type: 'record', id: 'a', target: a },
      { at: 2, type: 'cancel', id: 'a', target: a },
      { at: 3, type: 'record', id: 'b', target: b },
      { at: 5, type: 'draft', id: 'b', target: b, text: '草稿' },
    ])
  })

  it('rejects denied or revoked voice input without blocking typed chat', () => {
    expect(twice([
      { at: 0, type: 'microphone-permission', allowed: false },
      { at: 1, type: 'record', id: 'denied', target: a },
      { at: 2, type: 'transcript', id: 'denied', text: 'ignored' },
      { at: 3, type: 'send', id: 'typed', target: a },
      { at: 4, type: 'finish', id: 'typed' },
      { at: 5, type: 'microphone-permission', allowed: true },
      { at: 6, type: 'record', id: 'revoked', target: b },
      { at: 7, type: 'microphone-permission', allowed: false },
      { at: 8, type: 'transcript', id: 'revoked', text: 'ignored' },
    ])).toEqual([
      { at: 1, type: 'permission-denied', id: 'denied', target: a },
      { at: 3, type: 'send', id: 'typed', target: a },
      { at: 4, type: 'finish', id: 'typed', target: a },
      { at: 6, type: 'record', id: 'revoked', target: b },
      { at: 7, type: 'permission-denied', id: 'revoked', target: b },
    ])
  })

  it('keeps an offline draft local, isolates disconnects and never resends on reconnect', () => {
    expect(twice([
      { at: 0, type: 'send', id: 'a', target: a },
      { at: 1, type: 'send', id: 'b', target: b },
      { at: 2, type: 'record', id: 'voice', target: a },
      { at: 3, type: 'disconnect', runtime: a.runtime },
      { at: 4, type: 'transcript', id: 'voice', text: 'offline draft' },
      { at: 5, type: 'send', id: 'blocked', target: a },
      { at: 6, type: 'finish', id: 'b' },
      { at: 7, type: 'reconnect', runtime: a.runtime },
      { at: 8, type: 'chunk', id: 'a', text: 'stale' },
      { at: 100_000, type: 'tick' },
    ])).toEqual([
      { at: 0, type: 'send', id: 'a', target: a },
      { at: 1, type: 'send', id: 'b', target: b },
      { at: 2, type: 'record', id: 'voice', target: a },
      { at: 3, type: 'disconnect', id: 'a', target: a },
      { at: 4, type: 'draft', id: 'voice', target: a, text: 'offline draft' },
      { at: 5, type: 'offline', id: 'blocked', target: a },
      { at: 6, type: 'finish', id: 'b', target: b },
    ])
  })

  it('runs equal deadlines in order and refuses backwards time', () => {
    const clock = new MockClock()
    const order: number[] = []
    clock.after(3, () => order.push(1))
    clock.after(3, () => order.push(2))
    clock.advanceTo(3)
    expect(order).toEqual([1, 2])
    expect(() => clock.advanceTo(2)).toThrow(RangeError)
  })
})
