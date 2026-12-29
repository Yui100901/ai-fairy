import type { QuotaItem, Snapshot } from './api'

// One slot for the last successful Codex read. Never persist dynamic strings:
// no server labels, model groups, login details or response/error bodies.
const key = 'fairy.codex.windows.v7'
export const lifetime = 24 * 60 * 60_000
const ids = ['codex/primary', 'codex/secondary']
const durations = ['5 小时', '7 天', '主要窗口', '次要窗口']

export function opaque(ref: unknown): ref is string {
  return typeof ref === 'string' && /^acct-[0-9a-f]{64}$/.test(ref)
}

export function forget() {
  try { localStorage.removeItem(key) } catch { /* Storage may be disabled. */ }
}

// Validate both the write projection and any untrusted WebView storage.
function decode(raw: string): Snapshot | undefined {
  if (raw.length > 1024) return
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data) || data.length !== 3) return
  const [accountRef, observedAt, rows] = data
  const age = Date.now() - observedAt
  if (!opaque(accountRef) || !Number.isSafeInteger(observedAt) || observedAt <= 0 ||
      age < 0 || age >= lifetime || !Array.isArray(rows) || !rows.length || rows.length > 2) return
  const items: QuotaItem[] = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 4) return
    const [slot, duration, remaining, resetAt] = row
    if (!Number.isInteger(slot) || !Number.isInteger(duration) ||
        !Number.isFinite(remaining) || remaining < 0 || remaining > 100 ||
        (resetAt !== null && (!Number.isSafeInteger(resetAt) || resetAt <= 0 || resetAt > 253402300799000))) return
    const id = ids[slot], window = durations[duration]
    if (!id || !window || items.some(item => item.id === id)) return
    items.push({ id, group: 'Codex', window, unit: 'percent', remaining, resetAt })
  }
  return { runtime: 'codex', accountRef, observedAt, items }
}

export function remember(snapshot: Snapshot) {
  if (snapshot.runtime !== 'codex') return
  if (!opaque(snapshot.accountRef)) return forget()
  const rows = snapshot.items.flatMap(item => {
    const slot = ids.indexOf(item.id)
    const duration = durations.indexOf(item.window)
    return slot < 0 || duration < 0 || item.unit !== 'percent' || item.remaining === null
      ? [] : [[slot, duration, item.remaining, item.resetAt]]
  })
  try {
    const raw = JSON.stringify([snapshot.accountRef, snapshot.observedAt, rows])
    if (!decode(raw)) return forget()
    localStorage.setItem(key, raw)
  } catch { forget() }
}

// With no fresh account confirmation this only evicts malformed/expired data.
export function historyFor(confirmed?: string) {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return
    const snapshot = decode(raw)
    if (snapshot && confirmed === undefined) return
    if (snapshot && snapshot.accountRef === confirmed) return snapshot
  } catch { /* Ignore invalid or inaccessible storage. */ }
  forget()
}
