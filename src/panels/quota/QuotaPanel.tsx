import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isBuiltin, type PetId, type Builtin } from '../../preview/model'
import type { Profile } from '../../profiles/model'
import { isRuntime, sourceNames, type SourceId, type Level, type QuotaApi, type QuotaItem, type Snapshot } from '../../quota/api'
import { identity, Ledger } from '../../quota/ledger'
import { fresh, monitor, type View } from '../../quota/monitor'
import { amount } from '../../quota/format'
import { forget, historyFor } from '../../quota/history'
import { QuotaSettings, type Routing } from './routing'
import './quota.css'

interface Props {
  target?: ReactNode
  pets: Profile[]
  routing?: Routing
  loading?: boolean
  api?: QuotaApi
  onAccount: (runtime: Builtin, accountRef: string | null) => void
  onView?: (runtime: SourceId, view?: View) => void
  onAlert: (petId: PetId, level: Level, item: QuotaItem) => boolean
  epochs?: Partial<Record<PetId, number>>
  muted?: boolean
  quiet?: boolean
  onQuiet?: (quiet: boolean) => void
}

const local = (at: number) => new Date(at).toLocaleString(undefined, {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function Limit({ ledger, snapshot, item }: {
  ledger: Ledger; snapshot: Snapshot; item: QuotaItem
}) {
  const [limit, setLimit] = useState(() => ledger.limit(snapshot, item))
  const [value, setValue] = useState(() => limit?.toString() ?? '')
  const unit = item.unit === 'count' ? '次' : item.currency || '金额'
  return <details className="balance-limit">
    <summary>{limit === undefined ? '设置提醒阈值' : '剩余不超过 ' + limit + ' ' + unit + '时提醒'}</summary>
    <form onSubmit={e => {
      e.preventDefault()
      const next = value === '' ? undefined : Number(value)
      ledger.setLimit(snapshot, item, next)
      setLimit(ledger.limit(snapshot, item))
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

function Items({ snapshot, ledger }: { snapshot: Snapshot; ledger: Ledger }) {
  return <ul>{snapshot.items.map(item => {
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
      {snapshot.runtime !== 'dsh' && item.unit !== 'percent' && <Limit ledger={ledger} snapshot={snapshot} item={item} />}
    </li>
  })}</ul>
}

function Source(props: Props & { runtime: SourceId; api: QuotaApi }) {
  const { runtime, api, pets, routing } = props
  const background = pets.some(p => routing?.open.includes(p.id))
  const [enabled, setEnabled] = useState(!!routing)
  const [view, update] = useState<View>({ busy: false })
  const active = useRef<ReturnType<typeof monitor> | undefined>(undefined)
  const latest = useRef(props)
  latest.current = props
  const [ledger] = useState(() => new Ledger())
  const name = sourceNames[runtime]
  const { error, busy } = view
  const snapshot = routing ? fresh(view) : view.snapshot

  // Revoke the card's copy before painting a new binding or disabled source.
  useLayoutEffect(() => {
    if (!enabled) return
    const source = monitor(runtime, api, {
      account(accountRef) {
        ledger.clear()
        if (runtime === 'codex' || runtime === 'antigravity') latest.current.onAccount(runtime, accountRef)
      },
      show(data) {
        const { pets, routing, muted, onAlert } = latest.current
        if (runtime === 'dsh' || muted) return
        // The visible house uses the first opted-in card. While hidden,
        // only an open window on this source can consume the shared mark.
        const targets = document.hidden
          ? pets.filter(p => p.enabled && p.alerts && routing?.open.includes(p.id))
          : pets.filter(p => p.alerts).slice(0, 1)
        if (targets.length) ledger.observe(data, (level, item) =>
          targets.some(p => onAlert(p.id, level, item)), Date.now())
      },
      update(next) {
        update(next)
        latest.current.onView?.(runtime, next)
      },
    }, background)
    active.current = source
    return () => {
      active.current = undefined
      source.close()
      ledger.clear()
      latest.current.onView?.(runtime)
    }
  }, [api, enabled, ledger, runtime])

  useLayoutEffect(() => { active.current?.setBackground(background) }, [background])
  if (routing && !snapshot) return null
  return <section id={'balance-' + runtime} tabIndex={-1}
    className={'balance-source ' + runtime} aria-label={name + ' 额度'}>
    <div className="balance-line">
      <div><h3>{name}</h3><small>{pets.map(p => p.name).join('、')}</small></div>
      <button className="balance-toggle" aria-pressed={enabled} onClick={() => {
        if (routing) return routing.toggle(runtime)
        if (enabled && runtime === 'codex') forget()
        update({ busy: false })
        setEnabled(!enabled)
      }}>{enabled ? '停用' : '启用查询'}</button>
    </div>
    {enabled && <>
      {error && <p className="balance-error" role="status">{error}
        {snapshot?.items.some(i => i.remaining !== null) && '，以下为上次数据，已过期'}</p>}
      {snapshot && <Items key={snapshot.accountRef} snapshot={snapshot} ledger={ledger} />}
      <div className="balance-line balance-refresh">
        <small>{snapshot?.items.some(i => i.remaining !== null)
          ? '最近成功 · ' + local(snapshot.observedAt) : '尚无成功记录'}</small>
        <button onClick={() => void active.current?.refresh()} disabled={busy}>
          {busy ? '查询中…' : '刷新'}
        </button>
      </div>
    </>}
  </section>
}

export function QuotaPanel({ target, pets, api, epochs, routing, loading, muted, quiet: controlled, onQuiet, ...callbacks }: Props) {
  const [localQuiet, setQuiet] = useState(false)
  const quiet = controlled ?? localQuiet
  const assigned = (id: SourceId) => pets.filter(p => (routing ? routing.source(p) : p.runtime) === id)
  const binding = (runtime: SourceId) => JSON.stringify([runtime, isRuntime(runtime) && epochs?.[runtime],
    isRuntime(runtime) && pets.filter(p => p.runtime === runtime &&
      (runtime !== 'dsh' || (p.dshEnabled && p.dshBalance))).map(p => [p.id, p.generation, p.accountRef]).sort()])
  const codex = binding('codex')
  const previous = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!api || loading) return
    if (previous.current !== undefined && previous.current !== codex) forget()
    else historyFor()
    previous.current = codex
  }, [codex, api, loading])

  const runtimes = !api || !pets.length ? [] : routing?.active ?? [...new Set(pets.map(p => p.runtime).filter(isBuiltin))]
  return <section className={'balance-panel' + (routing ? ' automatic' : '')} aria-label="官方额度">
    <div className="balance-heading">
    <div className="balance-line">
      <h2>通用提醒与勿扰</h2>
      <label><input type="checkbox" checked={quiet} onChange={e => {
        if (controlled == null) setQuiet(e.target.checked)
        onQuiet?.(e.target.checked)
      }} />本次勿扰</label>
    </div>
    <p>{quiet ? '本次勿扰中，自动提醒与自动朗读已暂停。' : '勿扰已关闭。'}不影响手动查询，重启后恢复正常。</p>
    <h2>额度提醒</h2>
    {target}
    {routing && <QuotaSettings routing={routing} />}
    {!api || !pets.length ? <p>{!api ? '桌面版可查看官方额度。' : '启用精灵后可查看额度。'}本次勿扰会暂停自动提醒与朗读。</p>
      : <p>{routing ? '可见时每 5 分钟刷新，Claude Code 每 30 秒检查本地状态。' : '启用后通过本机官方运行时联网查询，窗口可见时每 5 分钟刷新。'}剩余 20%、10% 和用尽时提醒。</p>}
    {runtimes.includes('codex') && <p>Codex 的最近一次通用额度会在本机保留 24 小时，仅在确认同一账号后显示。停用即清除。</p>}
    </div>
    <div className="balance-grid">
      {api && runtimes.map(runtime => {
        const bound = assigned(runtime)
        return <Source key={binding(runtime) + '/' + routing?.epoch} routing={routing} runtime={runtime} pets={bound} api={api}
          {...callbacks} muted={muted || quiet} />
      })}
    </div>
  </section>
}
