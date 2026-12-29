import { sourceNames, type SourceId, type QuotaItem, type Snapshot } from './api'
import { amount } from './format'
import { identity } from './ledger'
import { fresh, type View } from './monitor'

export interface CardBalance {
  available: boolean
  automatic?: boolean
  source?: SourceId
  view?: View
}

export function rows({ runtime, items }: Snapshot) {
  if (runtime !== 'codex') return items.slice(0, 2)
  // The native adapter labels each actual duration. A weekly window may be
  // primary or secondary; a separate model's bucket cannot fill a missing one.
  return items.filter(item => item.unit === 'percent' &&
    (item.id === 'codex/primary' || item.id === 'codex/secondary'))
    .sort((a, b) => Number(a.window === '7 天') - Number(b.window === '7 天'))
}

function Row({ runtime, item }: { runtime: SourceId; item: QuotaItem }) {
  const name = runtime === 'codex' ? item.window
    : [...new Set([item.group, item.window || item.id].filter(Boolean))].join(' · ')
  const expired = item.resetAt !== null && item.resetAt <= Date.now()
  const meter = item.unit === 'percent' && !expired ? item.remaining : null
  return <div className={'quota' + (meter !== null && meter <= 20 ? ' low' : '')}>
    <span title={name}>{name}</span>
    {meter !== null && <meter aria-label={name + '剩余额度'} min={0} max={100} value={meter} />}
    <strong>{expired ? '待确认' : amount(item)}</strong>
  </div>
}

function status(available: boolean, view?: View) {
  if (!available) return '暂不可用'
  if (!view) return '未启用'
  if (view.busy) return '查询中…'
  const { snapshot } = view
  if (view.error) return snapshot?.items.some(i => i.remaining !== null) ? '已过期' : '查询失败'
  if (!snapshot) return '等待查询'
  return new Date(snapshot.observedAt).toLocaleTimeString(undefined, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
}

export function CardQuota({ runtime: fallback, source: runtime = fallback, automatic, available, view }: CardBalance & { runtime: SourceId }) {
  const snapshot = automatic ? fresh(view) : available && !view?.error && !view?.busy ? view?.snapshot : undefined
  const items = snapshot ? rows(snapshot) : []
  if (automatic && (!available || !snapshot)) return null
  const label = runtime === 'antigravity' && snapshot && snapshot.items.length > items.length
    ? `额度 · ${snapshot.items.length} 项` : '剩余额度'
  return <div className="card-balance">
    <div className="balance-line">
      <span>{sourceNames[runtime]} {label}</span>
      <small>{status(available, view)}</small>
    </div>
    {items.map(item => <Row key={identity(item)} runtime={runtime} item={item} />)}
    {view?.error && !view.busy && <p>{view.error}</p>}
    {snapshot && !items.length && <p>暂无通用额度，可查看分组详情。</p>}
  </div>
}

export function CardQuotaButton({ runtime: fallback, source: runtime = fallback, automatic, available, view }: CardBalance & { runtime: SourceId }) {
  if (automatic && (!available || !fresh(view))) return null
  const id = 'balance-' + runtime
  return <button type="button" disabled={!available} aria-controls={id} onClick={() => {
    const panel = document.getElementById(id)
    const target = view ? panel : panel?.querySelector<HTMLButtonElement>('.balance-toggle')
    target?.focus({ preventScroll: true })
    panel?.scrollIntoView?.({ block: 'center' })
  }}>{view ? '额度详情' : '额度设置'}</button>
}
