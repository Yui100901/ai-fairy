import { expect, it } from 'vitest'
import type { Settings } from '../social/model'
import { cards, fresh, permitted, valid, type Plan } from './clock'
import { draftOf } from './client'

const plan = (diff: Partial<Plan> = {}): Plan => ({ ...fresh('codex', 1735689600000),
  id: 'one', message: '来接纸团', kind: 'daily', ...diff })

it('only lists a permitted first cooperation card, independent of actor order', () => {
  const p = plan({ kind: 'bond', partner: 'other', event: 'paper' })
  const settings = { storage: true, config: { memory: true }, pairs: [{ a: 'other', b: 'codex', paused: false,
    cards: [{ event: 'paper', day: 20241001, reversed: true }] }] } as Settings
  expect(permitted(p, settings)).toBe(true)
  settings.config.memory = false
  expect(permitted(p, settings)).toBe(false)
  settings.config.memory = true
  settings.pairs[0]!.paused = true
  expect(cards(settings, p.target)).toEqual([])
  settings.pairs = []
  expect(permitted(p, settings)).toBe(false)
})

it('validates draft fields for preview and never submits computed delivery state', () => {
  const p = plan()
  expect(valid(p, 'codex')).toBe(true)
  expect(valid(p, 'other')).toBe(false)
  expect(valid(plan({ date: '2025-02-29' }))).toBe(false)
  expect(valid(plan({ action: '__proto__' }))).toBe(false)
  const value = draftOf({ ...p, through: '2024-09-01', delivered: true, nextAt: 123, waiting: true })
  for (const key of ['since', 'through', 'delivered', 'nextAt', 'waiting']) expect(value).not.toHaveProperty(key)
})
