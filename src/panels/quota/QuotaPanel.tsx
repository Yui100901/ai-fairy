import { useState, type ReactNode } from 'react'
import type { Profile } from '../../profiles/model'
import { sourceNames, type SourceId, type QuotaItem, type Snapshot } from '../../quota/api'
import type { View } from '../../quota/monitor'
import { amount, identity } from '../../quota/format'
import { QuotaSettings, type Routing } from './routing'
import './quota.css'

interface Props {
  overview?: ReactNode
  target?: ReactNode
  pets: Profile[]
  routing?: Routing
  views: Partial<Record<SourceId, View>>
  quiet: boolean
  onQuiet(quiet: boolean): void
}

const local = (at: number) => new Date(at).toLocaleString(undefined, {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function Limit({ limit, snapshot, item, save }: {
  limit?: number; snapshot: Snapshot; item: QuotaItem; save(value: number | null): void
}) {
  const [value, setValue] = useState(() => limit?.toString() ?? '')
  const unit = item.unit === 'count' ? '次' : item.currency || '金额'
  return <details className="balance-limit">
    <summary>{limit === undefined ? '设置提醒阈值' : '剩余不超过 ' + limit + ' ' + unit + '时提醒'}</summary>
    <form onSubmit={e => {
      e.preventDefault()
      save(value === '' ? null : Number(value))
    }}>
      <label>阈值（{unit}）
        <input type="number" value={value} min="0" step={item.unit === 'count' ? '1' : 'any'}
          onChange={e => setValue(e.target.value)} placeholder="关闭" />
      </label>
      <button type="submit" disabled={value === (limit?.toString() ?? '')}>保存</button>
    </form>
    <p>剩余不超过阈值的一半时加强提醒。留空保存可关闭。下次查询生效。</p>
    {!snapshot.accountRef && <p>当前账号无法识别，设置仅在本次连接内有效。</p>}
  </details>
}

function Items({ snapshot, view, routing }: { snapshot: Snapshot; view: View; routing: Routing }) {
  return <ul>{snapshot.items.map((item, index) => {
    const label = [item.group, item.id, item.window].filter(Boolean)
    return <li key={identity(item)}>
      <div className="balance-line">
        <span>{[...new Set(label)].join(' · ') || '默认额度'}</span>
        <strong>{amount(item)}</strong>
      </div>
      {item.unit === 'percent' && item.remaining !== null &&
        <meter aria-label="剩余额度" min="0" max="100" value={item.remaining}
          className={item.remaining <= 20 ? 'low' : ''} />}
      <small>{item.resetAt === null ? '重置时间未知'
        : (item.resetAt <= Date.now() ? '重置时间已过，等待确认 · ' : '预计重置 · ') + local(item.resetAt)}</small>
      {snapshot.runtime !== 'dsh' && item.unit !== 'percent' && !view.error && !view.busy &&
        <Limit key={view.limits?.[index] ?? 'off'} limit={view.limits?.[index] ?? undefined} snapshot={snapshot} item={item}
          save={value => routing.edit({ kind: 'limit', source: snapshot.runtime, reading: view.reading!, index, value })} />}
    </li>
  })}</ul>
}

function Source({ runtime, routing, pets, view }: {
  runtime: SourceId; routing: Routing; pets: Profile[]; view?: View
}) {
  const name = sourceNames[runtime]
  const { error, busy, snapshot } = view ?? {}
  return <section id={'balance-' + runtime} tabIndex={-1}
    className={'balance-source ' + runtime} aria-label={name + ' 额度'}>
    <div className="balance-line">
      <div><h3>{name}</h3><small>{pets.map(p => p.name).join('、')}</small></div>
      <button className="balance-toggle" onClick={() => routing.toggle(runtime)}>停用</button>
    </div>
      {error && <p className="balance-error" role="status">{error}
        {snapshot?.items.some(i => i.remaining !== null) && '，以下为上次数据，已过期'}</p>}
      {snapshot && view && <Items key={snapshot.accountRef} snapshot={snapshot} routing={routing} view={view} />}
      <div className="balance-line balance-refresh">
        <small>{snapshot?.items.some(i => i.remaining !== null)
          ? '最近成功 · ' + local(snapshot.observedAt) : '尚无成功记录'}</small>
        <button onClick={() => routing.edit({ kind: 'refresh', source: runtime })} disabled={busy}>
          {busy ? '查询中…' : '刷新'}
        </button>
      </div>
  </section>
}

export function QuotaPanel({ overview, target, pets, views, routing, quiet, onQuiet }: Props) {
  const runtimes = routing?.active ?? []
  return <section className={'balance-panel' + (routing ? ' automatic' : '')} aria-label="官方额度">
    <div className="balance-heading">
    <div className="balance-line">
      <h2>通用提醒与勿扰</h2>
      <label><input type="checkbox" checked={quiet} onChange={e => {
        onQuiet(e.target.checked)
      }} />本次勿扰</label>
    </div>
    <p>{quiet ? '本次勿扰中，自动提醒与自动朗读已暂停。' : '勿扰已关闭。'}不影响手动查询，重启后恢复正常。</p>
    {overview}
    <h2>额度提醒</h2>
    {target}
    {routing && <QuotaSettings routing={routing} />}
    {!routing || !pets.length ? <p>{!routing ? '桌面版可查看官方额度。' : '启用精灵后可查看额度。'}本次勿扰会暂停自动提醒与朗读。</p>
      : <p>可见时每 5 分钟刷新，Claude Code 每 30 秒检查本地状态。剩余 20%、10% 和用尽时提醒。</p>}
    {runtimes.includes('codex') && <p>Codex 的最近一次通用额度会在本机保留 24 小时，仅在确认同一账号后显示。停用即清除。</p>}
    </div>
    <div className="balance-grid">
      {routing && runtimes.map(runtime =>
        <Source key={runtime} routing={routing} runtime={runtime} view={views[runtime]}
          pets={pets.filter(p => routing.source(p) === runtime)} />)}
    </div>
  </section>
}
