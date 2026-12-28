import type { QuotaItem } from './api'

export function amount(item: QuotaItem) {
  if (item.remaining === null) return '不可用'
  const unit = item.unit === 'percent' ? '%' : item.unit === 'count' ? ' 次'
    : ' ' + (item.currency || '币种未知')
  return item.remaining.toLocaleString(undefined, { maximumSignificantDigits: 12 }) + unit
}
