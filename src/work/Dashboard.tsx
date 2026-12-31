import { useLayoutEffect, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { actionPose } from '../appearance/actions'
import { appNames, petLabel, shortId, type Profile } from '../profiles/model'
import { supportsBridge } from './WorkPanel'
import { labels, type WorkFeed } from './model'
import { freshFeed, readReview, ReviewCursor, writeReview, type Epochs, type Feeds, type Offline, type Review } from './review'
import { cueFor, details, readMapping } from './visual'
import './dashboard.css'

interface Sources { pets: Profile[]; feeds: Feeds; offline: Offline }
type Store = ReturnType<typeof useReview>

// This observer lives with the existing subscription owner, even when the
// lazy dashboard is hidden. It never opens or polls a work channel.
export function useReview({ pets, feeds, offline, epochs, ready }: Sources & { epochs: Epochs; ready: boolean }) {
  const [cursor] = useState(() => new ReviewCursor())
  const [review, set] = useState(() => readReview(Date.now()))
  const [failed, warn] = useState(false)
  useLayoutEffect(() => {
    if (!ready) return
    const next = cursor.observe(review, pets, feeds, offline, epochs, Date.now())
    if (next !== review) set(next)
  }, [pets, feeds, offline, epochs, cursor, review, ready])
  useLayoutEffect(() => {
    if (!ready) return
    warn(!writeReview(review))
    if (!review.days.length) return
    // Retention uses local calendar days, including DST transitions.
    const midnight = new Date()
    midnight.setHours(24, 0, 0, 0)
    const refresh = () => set(old => ({ ...old }))
    const timer = window.setTimeout(refresh, Math.max(1, midnight.getTime() - Date.now()))
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [review, ready])

  function clear(runtime?: string) {
    set(old => ({ ...old, days: runtime ? old.days.filter(d => d.runtime !== runtime) : [] }))
  }
  return { ...review, failed, clear, toggle: () => set(old => ({ ...old, enabled: !old.enabled })) }
}

export function status(feed: WorkFeed | undefined, disconnected: boolean, now: number) {
  if (disconnected) return '已断开'
  if (!feed) return '未启用'
  if (feed.updated === undefined) return '等待接入'
  if (!feed.phase || feed.source === 'simulation' && (!feed.expires || now >= feed.expires || feed.updated > now)) return '已过期'
  return '活动'
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false })
const date = (ms: number) => new Date(ms).toLocaleDateString('zh-CN')

function History({ enabled, days, failed, clear, toggle, pets }: Store & { pets: Profile[] }) {
  const [source, select] = useState('')
  const options = [...new Set(days.map(d => d.runtime))]
  const active = options.find(value => value === source)
  const records: Review['days'] = days.filter(d => !active || d.runtime === active).sort((a, b) => b.last - a.last)
  return <section className="work-history" aria-label="本地活动回顾">
    <header>
      <h3>本地活动回顾</h3>
      <label><input type="checkbox" checked={enabled} onChange={toggle} /> 记录活动</label>
      <span>{enabled ? '记录中' : days.length ? '已暂停' : '默认关闭'}</span>
    </header>
    <p>仅记录开启期间收到的本地状态，按本机日期和绑定保存最近 30 天。区间只标首末观察时间，暂停、离线或休眠时可能漏记。模拟不计入，过期不算完成。</p>
    <p>关闭工作联动、换绑、授权变化或删除会清除相应记录。暂停记录或临时断开会保留历史。</p>
    {failed && <p role="alert">无法更新本地存储，重新打开后可能恢复旧记录。</p>}
    {!days.length ? <p>暂无已记录活动。</p> : <>
      <div className="work-filters">
        <select aria-label="回顾来源" value={active ?? ''} onChange={e => select(e.target.value)}>
          <option value="">所有来源</option>
          {options.map(id => <option value={id} key={id}>{appNames[id]}</option>)}
        </select>
        <button type="button" disabled={!active} onClick={() => active && clear(active)}>清除此来源</button>
        <button type="button" onClick={() => clear()}>清空回顾</button>
      </div>
      <div className="work-table"><table>
        <caption>各绑定已见活动 · 数据不完整，不跨绑定合计</caption>
        <thead><tr><th>日期与时段</th><th>来源与精灵</th><th>完成</th><th>失败</th><th>并发峰值</th></tr></thead>
        <tbody>{records.map(row => {
          const pet = pets.find(p => p.id === row.id)
          if (!pet) return null
          return <tr key={row.id + '/' + row.first}>
            <td>{date(row.first)}<br />{clock(row.first)} – {clock(row.last)}</td>
            <td>{appNames[row.runtime]} · <bdi>{petLabel(pet, pets)}</bdi></td>
            <td>{row.done}</td><td>{row.failed}</td><td>{row.peak}</td>
          </tr>
        })}</tbody>
      </table></div>
    </>}
  </section>
}

export function Dashboard({ pets, feeds, offline, review, edit, visible }: Sources & {
  review: Store; edit: (pet: Profile) => void; visible: boolean
}) {
  const [source, filter] = useState('')
  const [id, choose] = useState('')
  const [mode, show] = useState('')
  const runtimes = [...new Set(pets.map(p => p.runtime))]
  const active = runtimes.find(value => value === source)
  const target = pets.find(p => p.id === id)
  const now = Date.now()
  const owners = new Map<WorkFeed, Profile>()
  const cards = pets.flatMap(pet => {
    const feed = freshFeed(pet, feeds)
    const state = status(feed, !!offline[pet.id], now)
    const current = state === '活动' ? feed : undefined
    if ((target && target !== pet) || (active && pet.runtime !== active) ||
        (mode === 'waiting' && !current?.counts.waiting) ||
        (mode === 'error' && !(current?.counts.failed || state === '已过期' || state === '已断开'))) return []
    const simulation = feed?.source === 'simulation'
    const label = petLabel(pet, pets)
    const owner = feed && owners.get(feed)
    if (feed && !owner) owners.set(feed, pet)
    const atom = current && cueFor(current, readMapping(pet.id))?.atom
    return [{ simulation, view: <article key={pet.id} aria-label={label} data-state={state} data-phase={current?.phase}>
      <header>
        {visible && <Fairy target="home" instanceId={pet.id} revision={pet.generation} packId={pet.packId}
          modelSettings={pet.modelSettings ?? undefined} appearance={pet.appearance} size={54} still
          action={atom ?? 'idle'} pose={actionPose(atom ?? 'idle')} />}
        <div><strong><bdi>{label}</bdi></strong><small>{appNames[pet.runtime]} · {shortId(pet.id)}</small></div>
        <span>{state}</span>
      </header>
      <small>{simulation ? '模拟事件' : feed || supportsBridge(pet) ? '本地状态桥' : '此绑定仅支持模拟'}</small>
      {owner ? <p>与 {petLabel(owner, pets)} 共用同一快照，仅展示一次。</p> : <>
        <div className="work-phase">
          <strong>{current?.phase ? labels[current.phase] : '—'}{current?.detail && ' · ' + details[current.detail]}</strong>
          <span>有效任务 {current?.active ?? '未知'}</span>
        </div>
        {current && <p>等待 {current.counts.waiting} · 进行中 {current.active - current.counts.waiting}</p>}
        {current && current.counts.done + current.counts.failed > 0 &&
          <p>刚刚结束 · 完成 {current.counts.done} · 失败 {current.counts.failed}</p>}
        {feed?.updated !== undefined && <p>本次接入已见完成 {feed.results.done} · 失败 {feed.results.failed}</p>}
      </>}
      <small>更新于 {feed?.updated !== undefined ? date(feed.updated) + ' ' + clock(feed.updated) : '未知'}</small>
      <button type="button" onClick={() => edit(pet)} aria-label={'查看' + label + '的工作联动'}>工作联动设置</button>
    </article> }]
  })
  const real = cards.filter(c => !c.simulation)
  const sims = cards.filter(c => c.simulation)
  return <div className="work-overview">
    <h2>工作概览</h2>
    <p>本地状态桥仅接收匿名阶段、时间和可选活动类型。外部会话、真实来源和未报告的数据未知。同一 Agent 可能投递到多个绑定，以下按绑定展示，不合计。</p>
    <div className="work-filters">
      <label>来源<select value={active ?? ''} onChange={e => filter(e.target.value)}>
        <option value="">所有来源</option>
        {runtimes.map(runtime => <option key={runtime} value={runtime}>{appNames[runtime]}</option>)}
      </select></label>
      <label>精灵<select value={target?.id ?? ''} onChange={e => choose(e.target.value)}>
        <option value="">所有精灵</option>
        {pets.map(p => <option key={p.id} value={p.id}>{petLabel(p, pets)}</option>)}
      </select></label>
      <label>状态<select value={mode} onChange={e => show(e.target.value)}>
        <option value="">所有状态</option><option value="waiting">等待处理</option><option value="error">失败、过期或断开</option>
      </select></label>
    </div>
    {real.length > 0 && <div className="work-grid">{real.map(row => row.view)}</div>}
    {sims.length > 0 && <section aria-label="模拟状态"><h3>模拟事件 · 不计入回顾</h3>
      <div className="work-grid">{sims.map(row => row.view)}</div></section>}
    {!cards.length && <p>没有符合条件的精灵。</p>}
    <History pets={pets} {...review} />
  </div>
}
