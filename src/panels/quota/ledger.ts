import type { Level, QuotaItem, Snapshot } from './api'

export function identity(item: QuotaItem) {
  return JSON.stringify([item.group, item.id, item.window, item.unit, item.currency ?? null])
}

type Tier = Exclude<Level, 'restored'>
interface Mark { reset: number | null; tier: Tier; recovered: boolean }
const ranks = { restored: 0, low: 1, urgent: 2, empty: 3 }

function tier(value: number, limit: number): Tier | undefined {
  if (value === 0) return 'empty'
  if (value <= limit / 2) return 'urgent'
  if (value <= limit) return 'low'
}

// This is a compact lookup key, not an account identifier. Keep provider
// labels, including user-configurable group names, out of WebView storage.
function slot(snapshot: Snapshot, item: QuotaItem) {
  const key = identity(item)
  let a = 5381
  let b = 0
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(33, a) ^ key.charCodeAt(i)
    b = Math.imul(65599, b) + key.charCodeAt(i)
  }
  return ['fairy.quota.v1', snapshot.runtime, snapshot.accountRef, a >>> 0, b >>> 0].join('.')
}

function durable(snapshot: Snapshot) {
  return /^acct-[0-9a-f]{16,64}$/i.test(snapshot.accountRef ?? '')
}

function validLimit(value: number, item: QuotaItem) {
  return Number.isFinite(value) && value >= 0 &&
    (item.unit !== 'count' || Number.isSafeInteger(value))
}

export class Ledger {
  // A missing account reference is only meaningful within this connection.
  private memory = new Map<string, string>()

  clear() {
    this.memory.clear()
  }

  private read(snapshot: Snapshot, key: string) {
    if (this.memory.has(key)) return this.memory.get(key)
    try { if (durable(snapshot)) return localStorage.getItem(key) }
    catch { /* Storage unavailable. Continue with per-connection deduplication. */ }
  }

  private save(snapshot: Snapshot, key: string, value: string | null) {
    if (value === null) this.memory.delete(key)
    else this.memory.set(key, value)
    try {
      if (!durable(snapshot)) return
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch { /* Never fail a quota read because storage is full. */ }
  }

  limit(snapshot: Snapshot, item: QuotaItem) {
    if (item.unit === 'percent') return 20
    const saved = this.read(snapshot, slot(snapshot, item) + '.limit')
    if (saved && validLimit(Number(saved), item)) return Number(saved)
  }

  setLimit(snapshot: Snapshot, item: QuotaItem, limit?: number) {
    if (item.unit === 'percent' || (limit !== undefined && !validLimit(limit, item))) return
    if (limit === this.limit(snapshot, item)) return
    const key = slot(snapshot, item)
    this.save(snapshot, key + '.limit', limit === undefined ? null : String(limit))
    this.save(snapshot, key, null)
  }

  private mark(snapshot: Snapshot, key: string): Mark | undefined {
    const data = this.read(snapshot, key)
    if (!data) return
    try {
      const m = JSON.parse(data)
      if (['low', 'urgent', 'empty'].includes(m?.tier) && typeof m.recovered === 'boolean' &&
          (m.reset === null || Number.isSafeInteger(m.reset))) return m
    } catch { /* Ignore corrupt or older markers. */ }
  }

  // One display per source and sample, even if several windows cross a tier.
  // Never mark an alert as shown until the pet actually accepts it.
  observe(snapshot: Snapshot, show: (level: Level, item: QuotaItem) => boolean, now: number) {
    const changes: { key: string; level: Level; mark: Mark; item: QuotaItem }[] = []
    let anyLow = false
    for (const item of snapshot.items) {
      const limit = this.limit(snapshot, item)
      if (limit === undefined || item.remaining === null ||
          (item.resetAt !== null && item.resetAt <= now)) continue
      const key = slot(snapshot, item)
      const prev = this.mark(snapshot, key)
      const level = tier(item.remaining, limit)
      if (level) {
        anyLow = true
        // With no reset time, recovery ends the low-balance episode.
        if (prev && prev.reset === item.resetAt && (prev.reset !== null || !prev.recovered) &&
            ranks[prev.tier] >= ranks[level]) continue
        changes.push({ key, item, level, mark: { tier: level, reset: item.resetAt, recovered: false } })
      } else if (prev && !prev.recovered) {
        changes.push({ key, item, level: 'restored', mark: { ...prev, recovered: true } })
      }
    }
    const active = changes.filter(change => !anyLow || change.level !== 'restored')
    const highest = active.sort((a, b) => ranks[b.level] - ranks[a.level])[0]
    if (!highest || !show(highest.level, highest.item)) return
    for (const { key, mark } of active) this.save(snapshot, key, JSON.stringify(mark))
  }
}
