import { useLayoutEffect, useRef, useState } from 'react'
import type { PetId } from '../../preview/model'
import { appNames, type Profile } from '../../profiles/model'
import type { Level, QuotaApi, QuotaItem, Snapshot } from './api'
import { identity, Ledger } from './ledger'
import { monitor, type View } from './monitor'
import { amount } from './format'
import { forget, historyFor } from './history'
import './quota.css'

interface Props {
  pets: Profile[]
  loading?: boolean
  api?: QuotaApi
  onAccount: (runtime: PetId, accountRef: string | null) => void
  onView?: (runtime: PetId, view?: View) => void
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
      {item.unit !== 'percent' && <Limit ledger={ledger} snapshot={snapshot} item={item} />}
    </li>
  })}</ul>
}

function Source(props: Props & { runtime: PetId; api: QuotaApi }) {
  const { runtime, api, pets } = props
  const [enabled, setEnabled] = useState(false)
  const [view, update] = useState<View>({ busy: false })
  const active = useRef<ReturnType<typeof monitor> | undefined>(undefined)
  const latest = useRef(props)
  latest.current = props
  const [ledger] = useState(() => new Ledger())
  const name = appNames[runtime]
  const { snapshot, error, busy } = view

  // Revoke the card's copy before painting a new binding or disabled source.
  useLayoutEffect(() => {
    if (!enabled) return
    const source = monitor(runtime, api, {
      account(accountRef) {
        ledger.clear()
        latest.current.onAccount(runtime, accountRef)
      },
      show(data) {
        const { pets, muted, onAlert } = latest.current
        const pet = pets.find(p => p.alerts && p.runtime === runtime)
        if (!muted && pet) ledger.observe(data, (level, item) => onAlert(pet.id, level, item), Date.now())
      },
      update(next) {
        update(next)
        latest.current.onView?.(runtime, next)
      },
    })
    active.current = source
    return () => {
      active.current = undefined
      source.close()
      ledger.clear()
      latest.current.onView?.(runtime)
    }
  }, [api, enabled, ledger, runtime])

  return <section id={'balance-' + runtime} tabIndex={-1}
    className={'balance-source ' + runtime} aria-label={name + ' 额度'}>
    <div className="balance-line">
      <div><h3>{name}</h3><small>{pets.map(p => p.name).join('、')}</small></div>
      <button className="balance-toggle" aria-pressed={enabled} onClick={() => {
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

export function QuotaPanel({ pets, api, epochs, loading, muted, quiet: controlled, onQuiet, ...callbacks }: Props) {
  const [localQuiet, setQuiet] = useState(false)
  const quiet = controlled ?? localQuiet
  const binding = (runtime: PetId) => JSON.stringify([runtime, epochs?.[runtime],
    pets.filter(p => p.runtime === runtime).map(p => [p.id, p.generation, p.accountRef])])
  const codex = binding('codex')
  const previous = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!api || loading) return
    if (previous.current !== undefined && previous.current !== codex) forget()
    else historyFor()
    previous.current = codex
  }, [codex, api, loading])
  if (!api || !pets.length) return null
  const runtimes = [...new Set(pets.map(p => p.runtime))]
  return <section className="balance-panel" aria-label="官方额度">
    <div className="balance-line">
      <h2>官方额度</h2>
      <label><input type="checkbox" checked={quiet} onChange={e => {
        if (controlled == null) setQuiet(e.target.checked)
        onQuiet?.(e.target.checked)
      }} />本次勿扰</label>
    </div>
    <p>启用后通过本机官方运行时联网查询，窗口可见时每 5 分钟刷新。剩余 20%、10% 和用尽时提醒。</p>
    {runtimes.includes('codex') && <p>Codex 的最近一次通用额度会在本机保留 24 小时，仅在确认同一账号后显示。停用即清除。</p>}
    <div className="balance-grid">
      {runtimes.map(runtime => {
        const bound = pets.filter(p => p.runtime === runtime)
        return <Source key={binding(runtime)} runtime={runtime} pets={bound} api={api}
          {...callbacks} muted={muted || quiet} />
      })}
    </div>
  </section>
}
