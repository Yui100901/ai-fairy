// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { Care } from './Care'
import { advance, block, configure, disable, pause, restart, start, stops, trigger, type Event, type Stop } from './careModel'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

const a: Event = { pet: 'white', kind: 'finished' }
const b: Event = { pet: 'star', kind: 'head' }
const copy: Event = { ...a, copy: true }
const pair = () => configure(configure(start(), 'white', { enabled: true }), 'star', { enabled: true })

it('requires per-original and per-event opt-in and excludes temporary copies', () => {
  expect(trigger(start(), [a, b, copy]).active).toBeUndefined()
  let s = configure(start(), 'white', { enabled: true, head: false })
  expect(trigger(s, [b, copy, { ...a, kind: 'head' }]).active).toBeUndefined()
  s = trigger(s, [copy, a], () => 0)
  expect(s.active?.line).toBe('一起伸个懒腰吧？')
  expect(s.pets.white.count).toBe(1)
  expect(s.pets.star.count).toBe(0)
  expect(advance(s, 5).active).toBeUndefined()
})

it('prefers direct interaction, uses a deterministic fair tie break and never queues a loser', () => {
  const first = trigger(pair(), [a, b])
  expect(first.active?.pet).toBe('star')
  expect(trigger(advance(first, 59), [a]).active).toBeUndefined()
  expect(trigger(advance(first, 60), [a]).active?.pet).toBe('white')
  const both = [{ ...b, kind: 'finished' as const }, a]
  const round = trigger(pair(), both)
  expect(round.active?.pet).toBe('white')
  expect(trigger(advance(round, 1800), both).active?.pet).toBe('star')
  expect(advance(round, 1800).active).toBeUndefined()
})

it('persists a 30-minute cooldown, daily cap and global interval across simulated restarts and toggles', () => {
  const s = restart(trigger(pair(), [a]))
  expect(s.active).toBeUndefined()
  expect(trigger(s, [b]).active).toBeUndefined()
  const other: Event = { ...b, kind: 'finished' }
  expect(trigger(advance(s, 599), [other]).reason).toContain('休息提醒间隔中')
  expect(trigger(advance(s, 600), [other]).active?.pet).toBe('star')
  expect(trigger(advance(s, 1799), [a]).active).toBeUndefined()
  const second = trigger(advance(s, 1800), [a])
  expect(second.pets.white.count).toBe(2)
  const third = trigger(advance(second, 1800), [a])
  const restored = configure(restart(disable(third)), 'white', { enabled: true })
  expect(trigger(advance(restored, 1800), [a]).reason).toContain('已达今日上限')
  expect(trigger(advance(restored, 86400), [a]).pets.white.count).toBe(1)
})

it('handles overnight and daytime quiet hours with exclusive end, and carries cooldown over midnight', () => {
  const night = advance(pair(), 13 * 3600)
  expect(trigger(night, [a]).reason).toContain('安静时段')
  expect(trigger(advance(night, 35999), [a]).active).toBeUndefined()
  expect(trigger(advance(night, 36000), [a]).active?.pet).toBe('white')
  const midday = configure(pair(), 'white', { from: 9, until: 11 })
  expect(trigger(midday, [a]).active).toBeUndefined()
  expect(trigger(advance(midday, 7200), [a]).active?.pet).toBe('white')
  const late = trigger(configure(advance(night, 7140), 'white', { from: 0, until: 0, limit: 1 }), [a])
  const midnight = restart(advance(late, 60))
  expect(midnight.pets.white.count).toBe(0)
  expect(trigger(midnight, [a]).reason).toContain('休息提醒间隔中')
  expect(trigger(advance(midnight, 540), [a]).reason).toContain('单只冷却中')
})

it('immediately stops on any blocker, pause or shutdown, including across a simulated restart', () => {
  for (const stop of Object.keys(stops) as Stop[]) {
    const s = block(trigger(pair(), [a]), stop)
    expect(s.active).toBeUndefined()
    const after = trigger(advance(restart(s), 3600), [a, b, copy])
    expect(after.active).toBeUndefined()
    expect(after.pets.star.count).toBe(0)
    expect(block(after, stop).active).toBeUndefined()
  }
  const active = trigger(pair(), [a])
  expect(configure(active, 'white', { enabled: false }).active).toBeUndefined()
  expect(pause(active).active).toBeUndefined()
  expect(trigger(advance(restart(pause(active)), 3600), [b]).active).toBeUndefined()
  expect(disable(active).active).toBeUndefined()
  expect(trigger(advance(restart(disable(active)), 3600), [a, b]).active).toBeUndefined()
})

it.each([
  [120, 10, 5], [60, 20, 6], [5, 240, 6], [1, 1200, 6],
] as const)('measures two originals from 09:00 to 19:00 every %i minutes', (minutes, inputs, shown) => {
  let s = pair()
  let events = 0
  const last = { white: -Infinity, star: -Infinity }
  let latest = -Infinity
  for (let t = 0; t < 600; t += minutes) {
    s = trigger(s, [a, { ...b, kind: 'finished' }], () => 0)
    events += 2
    if (s.active) {
      expect(s.now - last[s.active.pet]).toBeGreaterThanOrEqual(1800)
      expect(s.now - latest).toBeGreaterThanOrEqual(600)
      last[s.active.pet] = latest = s.now
    }
    s = advance(s, minutes * 60)
  }
  expect(events).toBe(inputs)
  expect(s.pets.white.count + s.pets.star.count).toBe(shown)
})

it('keeps both originals and one copy silent during recording and DND; the prototype never calls network or IPC', () => {
  const fetch = vi.fn()
  const speak = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('speechSynthesis', { speak })
  render(<Care />)
  const click = (text: string) => fireEvent.click(screen.getByText(text))
  click('开启小白')
  click('开启星星')
  for (const label of ['录音', '勿扰']) {
    click(label)
    click('同时触发两只')
    click('小白和一个副本')
    expect(screen.getByText('安静待机')).toBeTruthy()
    click(label)
  }
  click('小白和一个副本')
  expect(screen.getByText(/小白开心地挥手/)).toBeTruthy()
  expect(screen.getByText('小白 · 今日 1 / 3 次')).toBeTruthy()
  click('一键关闭关心')
  expect(screen.getByText('安静待机')).toBeTruthy()
  click('＋1 小时')
  click('同时触发两只')
  expect(screen.getByText('安静待机')).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(speak).not.toHaveBeenCalled()
})
