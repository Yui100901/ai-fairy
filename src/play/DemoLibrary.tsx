import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { builtinSnapshot, onCatalogChanged, queryCatalog, readLibrary,
  type CatalogSnapshot } from '../appearance/catalog'
import { petLabel, type Profile } from '../profiles/model'
import { allowed, actorsNeeded, demoQuery, favoriteKey, fits, initialFilters, kinds, sources, type DemoEntry } from './demoCatalog'
import { inspectDemo, supportNames, type Inspection, type Support } from './inspectDemo'
import { starMail, type Score } from './score'
import captions from './starMailLines.json'
import './demoLibrary.css'

const fallback = builtinSnapshot({ entry: 'demo' })

export function useDemoDirectory(identity: string) {
  const [snapshot, set] = useState<CatalogSnapshot>(fallback)
  const minimum = useRef(0)
  const [epoch, refresh] = useState(0)
  const [failed, fail] = useState(false)
  const [loading, load] = useState(true)
  useEffect(() => {
    let live = true
    let request = 0
    let release: (() => void) | undefined
    async function update(minRevision = 0) {
      const run = ++request
      minimum.current = Math.max(minimum.current, minRevision)
      load(true)
      try {
        const value = await queryCatalog({ entry: 'demo' })
        if (!live || run !== request) return
        if (!Number.isSafeInteger(value.revision) || value.revision < minimum.current) throw new Error('目录正在更新')
        minimum.current = value.revision
        set(value)
        fail(false)
      } catch {
        // Preserve the last good directory for browsing only. A failed
        // refresh never authorizes a previously selected package.
        if (live && run === request) fail(true)
      } finally {
        if (live && run === request) load(false)
      }
    }
    void onCatalogChanged(event => {
      if (live && Number.isSafeInteger(event.revision)) void update(event.revision)
    })
      .then(off => { if (live) release = off; else off() }).catch(() => {})
      .finally(() => { if (live && !request) void update() })
    return () => { live = false; release?.() }
  }, [identity, epoch])
  return { snapshot, loading, failed, retry: () => refresh(n => n + 1) }
}

const storageKey = 'ai-fairy:favorite-demos:v1'
function readFavorites(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(value)) return new Set(value.filter(id => typeof id === 'string').map(favoriteKey))
  } catch { /* Storage is optional for a local preview. */ }
  return new Set()
}

interface Props {
  directory: ReturnType<typeof useDemoDirectory>
  cast: Profile[]
  identity: string
  ready: boolean
  linked: boolean
  control(entry: DemoEntry): ReactNode
  stage(score: Score): void
  children: ReactNode
}

export async function previewEntry(e: DemoEntry, cast: Profile[], revision: number): Promise<Inspection> {
  const item = e.item
  if (!fits(e, cast.length)) return { support: 'unavailable', details: ['请按出场顺序选择 ' + actorsNeeded(e) + '精灵。'] }
  if (e.mail) {
    const result = await inspectDemo(starMail, e.mail.id, cast, 'builtin')
    if (result.score) result.score.lines = captions
    return result
  }
  const review: Inspection = { support: 'review', details: ['动作库或可用入口已变化，请刷新目录后再试。'] }
  if (!item || !allowed(item)) return review
  if (item.reason) return { support: 'review', details: [item.reason] }
  try {
    const { sourceId, actionId } = item
    const library = await readLibrary(sourceId)
    const definition = library.atoms.find(a => a.id === actionId) ?? library.composites.find(a => a.id === actionId)
    if (library.revision !== item.version || library.hidden?.includes(actionId) || !definition?.entries.includes('demo')) return review
    const result = await inspectDemo(library, actionId, cast, sourceId)
    const current = await queryCatalog({ entry: 'demo', sourceId, actionId })
    if (revision !== current.revision || !current.items.some(a => allowed(a) && !a.reason &&
      a.sourceId === sourceId && a.actionId === actionId && a.version === item.version)) return review
    return result
  } catch { return review }
}

function Detail({ entry: e, cast, ready, control, stage, back, revision, onCheck }: Pick<Props, 'cast' | 'ready' | 'control' | 'stage'> & {
  entry: DemoEntry; back(): void; revision: number; onCheck(support: Support): void
}) {
  const [result, report] = useState<Inspection>()
  const [busy, working] = useState(false)
  const token = useRef(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const accepted = fits(e, cast.length)
  useLayoutEffect(() => {
    heading.current?.focus()
    return () => { ++token.current }
  }, [])
  useLayoutEffect(() => {
    const n = ++token.current
    if (e.controller) return
    working(true)
    void previewEntry(e, cast, revision).then(value => {
      if (token.current !== n) return
      report(value)
      onCheck(value.support)
      working(false)
    })
    return () => { ++token.current }
  }, [ready, e.key, revision])
  async function start() {
    if (!ready || busy || !result?.score) return
    const n = ++token.current
    working(true)
    const value = await previewEntry(e, cast, revision)
    if (n !== token.current || document.hidden) return
    working(false)
    report(value)
    onCheck(value.support)
    if (!value.score || value.support === 'unavailable' || value.support === 'review') return
    if (value.support === 'substitute' && !window.confirm('将预演「' + value.score.title + '」\n' +
        value.details.join('\n') + '\n按以上替代继续吗？')) return
    if (n === token.current && !document.hidden) stage(value.score)
  }
  const score = result?.score
  const blockedQuota = e.controller?.kind === 'quota' && !control(e)
  const message = blockedQuota ? '模拟额度只在静音预演中可用，请先取消桌面联动。'
    : !accepted ? '需要 ' + actorsNeeded(e) + '精灵，请调整出场名单。'
    : e.controller ? '按出场顺序操作，互动玩法由小屋控制。'
    : busy ? '正在核对当前形象…' : result && supportNames[result.support]
  return <section className="demo-detail" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); back() }
  }}>
    <div className="demo-row">
      <button type="button" onClick={back}>返回动作库</button>
      <h3 tabIndex={-1} ref={heading}>{e.label}</h3>
    </div>
    <p>{sources[e.source]} · {kinds[e.kind]} · {actorsNeeded(e)} · {e.item?.actionId ?? e.mail?.id ?? e.key}</p>
    <p role="status">{message}</p>
    {accepted && e.controller && !blockedQuota && <>
      <p>{cast.map(p => petLabel(p, cast)).join(' → ')}</p>
      <div className="demo-row">{control(e)}</div>
    </>}
    {result && <ul>{result.details.map((detail, i) => <li key={i}>{detail}</li>)}</ul>}
    {score && <>
      <details>
        <summary>时间线 · {score.duration} 毫秒 · {score.steps.length} 段</summary>
        <ol>{score.steps.map((s, i) => <li key={i}>{s.atMs}–{s.atMs + s.durationMs} ms ·
          {s.slot === undefined ? ' 舞台' : ' 角色 ' + (s.slot + 1)} · {s.action || (s.kind === 'prop' ? '道具' : '对白')}
          {s.marker && ' · 接点 ' + s.marker}</li>)}</ol>
      </details>
      <button className="demo-primary" type="button" disabled={busy || !ready} onClick={() => void start()}>
        {result.support === 'substitute' ? '确认替代并预演' : '开始预演'}
      </button>
    </>}
  </section>
}

export function DemoLibrary({ directory, cast, identity, ready, linked, control, stage, children }: Props) {
  const { snapshot, failed, loading, retry } = directory
  const [open, expand] = useState(false)
  const [filters, filter] = useState(initialFilters)
  const [favorites, store] = useState(readFavorites)
  const [checked, remember] = useState(new Map<string, Support>())
  const [selected, choose] = useState<DemoEntry>()
  const [limit, more] = useState(18)
  const focus = useRef<string | undefined>(undefined)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const scope = JSON.stringify([identity, snapshot.revision, linked])
  useLayoutEffect(() => { choose(undefined); remember(new Map()) }, [scope, snapshot, failed, loading])
  useLayoutEffect(() => {
    if (!selected && focus.current) {
      const row = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-entry]') ?? [])
        .find(item => item.dataset.entry === focus.current)
      const next = row ?? search.current
      next?.focus()
      focus.current = undefined
    }
  }, [selected])
  function favorite(key: string) {
    const next = new Set(favorites)
    if (next.has(key)) next.delete(key); else next.add(key)
    store(next)
    try { localStorage.setItem(storageKey, JSON.stringify([...next])) } catch { /* session only */ }
  }
  function update(patch: Partial<typeof filters>) {
    expand(true)
    choose(undefined)
    more(18)
    filter(old => ({ ...old, ...patch }))
  }
  function select(name: 'source' | 'kind' | 'support' | 'count', label: string, options: Record<string, string>) {
    return <select aria-label={label} value={filters[name]} onChange={event => update({ [name]: event.target.value })}>
      <option value="">{label}</option>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  }
  const results = !open ? [] : demoQuery(snapshot, {
    entry: 'demo', cast, revision: snapshot.revision, filters, favorites, checked, linked,
  })
  return <>
    <div className="demo-row demo-search">
      <input type="search" aria-label="搜索动作" placeholder="搜动作、标签或来源" ref={search} value={filters.search}
        onChange={e => update({ search: e.target.value })} />
      <button type="button" aria-expanded={open} onClick={() => { expand(!open); choose(undefined) }}>
        {open ? '常用动作' : '全部动作'}</button>
    </div>
    {failed && <p role="alert">目录更新失败，已发布动作仅供查看。仍可使用内置玩法。<button type="button" onClick={retry}>刷新目录</button></p>}
    {!open ? children : selected && !loading && !(failed && selected.item) ? <Detail key={scope + selected.key} entry={selected} cast={cast}
      ready={ready} control={control} stage={stage} revision={snapshot.revision}
      onCheck={support => remember(old => new Map(old).set(selected.key, support))}
      back={() => { focus.current = selected.key; choose(undefined) }} /> :
    <div className="demo-browser" ref={list}>
      <div className="demo-row demo-filters">
        {select('count', '人数', { 1: '单宠', 2: '双宠', 3: '三宠' })}
        {select('kind', '类别', kinds)}
        {select('source', '来源', sources)}
        {select('support', '支持程度', supportNames)}
        <label><input type="checkbox" checked={filters.favorite} onChange={e => update({ favorite: e.target.checked })} />仅收藏</label>
        <button type="button" onClick={() => update(initialFilters)}>清除筛选</button>
      </div>
      <p role="status">{loading ? '正在更新动作库…' : '共 ' + results.length + ' 项 · 选择动作查看分工与实际素材'}</p>
      <div className="demo-grid">
        {results.slice(0, limit).map(e => <div key={e.key} className="demo-entry" data-support={failed && e.item ? 'review' : e.support}>
          <button type="button" aria-label={e.label} data-entry={e.key} disabled={(loading && !e.controller) || (failed && !!e.item)}
            onClick={() => choose(e)}>
            <strong>{e.label}</strong>
            <small>{sources[e.source]} · {actorsNeeded(e)} · {failed && e.item ? '等待刷新' : supportNames[e.support]}</small>
          </button>
          <button type="button" aria-label={'收藏' + e.label} aria-pressed={favorites.has(e.key)}
            onClick={() => favorite(e.key)}>{favorites.has(e.key) ? '★' : '☆'}</button>
        </div>)}
      </div>
      {results.length > limit && <button type="button" onClick={() => more(limit + 18)}>显示更多</button>}
    </div>}
  </>
}
