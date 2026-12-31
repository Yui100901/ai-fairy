import type { QuotaItem, Snapshot } from './api'

export function amount(item: QuotaItem) {
  if (item.remaining === null) return '不可用'
  const unit = item.unit === 'percent' ? '%' : item.unit === 'count' ? ' 次'
    : ' ' + (item.currency || '币种未知')
  return item.remaining.toLocaleString(undefined, { maximumSignificantDigits: 12 }) + unit
}

export function rows({ runtime, items }: Snapshot) {
  if (runtime !== 'codex') return items.slice(0, 2)
  // The native adapter labels each actual duration. A weekly window may be
  // primary or secondary; a separate model's bucket cannot fill a missing one.
  return items.filter(item => item.unit === 'percent' &&
    (item.id === 'codex/primary' || item.id === 'codex/secondary'))
    .sort((a, b) => Number(a.window === '7 天') - Number(b.window === '7 天'))
}

export function identity(item: QuotaItem) {
  return JSON.stringify([item.group, item.id, item.window, item.unit, item.currency ?? null])
}
