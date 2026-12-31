import { useEffect, useRef, useState } from 'react'
import { onCatalogChanged, patchRule, type RuleOverride } from '../appearance/catalog'
import { prepareSingle, reference, resolveSingle } from '../runtime/single'
import { lookKey, newId, type Scene } from '../studio/model'
import { petLabel, type Profile } from './model'
import { checkRule, eventLabel, events, getRuleView, newRule, numbers, type RuleView } from './ruleDraft'
import './publishedRules.css'

interface Props {
  scenes?: readonly Scene[]
  roster?: Profile[]
  pet: Profile
  draft: Profile
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
}

function describe(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '无法读取动作库'
}

export function PublishedRules({ pet, draft, onBusy, onDirty, scenes, roster }: Props) {
  const [open, expand] = useState(false)
  const [view, setView] = useState<RuleView>()
  const [editing, edit] = useState<RuleOverride>()
  const [busy, lock] = useState(false)
  const [message, report] = useState('')
  const [problem, warn] = useState('')
  const [compare, review] = useState(false)
  const [changed, invalidate] = useState(false)
  const [remove, confirm] = useState(false)
  const version = useRef(0)
  const saving = useRef(false)
  const catalogRevision = useRef(0)
  const observedRevision = useRef(0)
  const switched = lookKey(pet) !== lookKey(draft)
  const current = view?.rules.find(row => row.ruleId === editing?.ruleId)
  const stale = changed || (view && (view.profileRevision !== pet.revision || view.appearanceId !== lookKey(pet)))
  const disabled = !pet.enabled || switched || !!editing && editing.appearanceId !== lookKey(pet)
  const key = editing && reference(editing)
  const missing = key && !view?.items.has(key)
  const error = editing && checkRule(editing)
  const inScope = (event: string) => !scenes || scenes.some(scene => event === 'pet.' + scene ||
    (scene === 'summon' && event === 'pet.arrive'))
  const rows = view?.rules.filter(r => inScope(r.event)) ?? []
  const templates = view?.templates.filter(t => t.rule && inScope(t.rule.event)) ?? []
  const choices = events.filter(e => inScope(e.event) || e.event === editing?.event)

  useEffect(() => { onDirty(!!editing) }, [editing, onDirty])
  useEffect(() => {
    if (!open) return
    let live = true
    let dispose: (() => void) | undefined
    void onCatalogChanged(({ revision }) => {
      if (!live) return
      observedRevision.current = Math.max(observedRevision.current, revision)
      if (revision > catalogRevision.current) invalidate(true)
    }).then(stop => { if (live) dispose = stop; else stop() }).catch(() => {})
    return () => { live = false; dispose?.(); ++version.current }
  }, [open])

  async function refresh() {
    const serial = ++version.current
    lock(true)
    warn('')
    report('')
    confirm(false)
    try {
      const result = await getRuleView(pet)
      if (serial !== version.current) return
      setView(result)
      // A catalogue notification may arrive between the snapshot and the rule list.
      catalogRevision.current = result.revision
      invalidate(observedRevision.current > result.revision)
      review(!!editing)
    } catch (e) {
      if (serial === version.current) warn(describe(e))
    } finally {
      if (serial === version.current) lock(false)
    }
  }

  function start(rule?: RuleOverride) {
    edit(rule)
    review(false)
    confirm(false)
    report('')
    warn('')
  }

  async function save(deleting = false) {
    if (busy || stale || disabled || !view || !editing || saving.current) return
    saving.current = true
    lock(true)
    onBusy(true)
    warn('')
    report('')
    try {
      const revision = await patchRule({ ...editing, remove: deleting, profileRevision: view.profileRevision,
        catalogRevision: view.revision })
      const rules = view.rules.filter(r => r.ruleId !== editing.ruleId)
      if (!deleting) rules.push(editing)
      rules.sort((a, b) => a.order - b.order || a.ruleId.localeCompare(b.ruleId))
      catalogRevision.current = revision
      invalidate(observedRevision.current > revision)
      setView({ ...view, revision, rules })
      start()
      report(deleting ? '已移除这条本只规则。' : '已保存这条本只规则，其他设置未变。')
    } catch (e) {
      warn(describe(e) + '。草稿已保留，请重新读取后核对。')
      invalidate(true)
    } finally {
      saving.current = false
      onBusy(false)
      lock(false)
    }
  }

  function update(change: Partial<RuleOverride>) {
    if (editing) edit({ ...editing, ...change })
    confirm(false)
  }

  return <section className="pet-fields pet-rules published-rules" aria-label="动作库行为规则">
    <div className="fs-row">
      <h3>动作库规则</h3>
      <button type="button" aria-expanded={open} disabled={busy || (!!editing && open)}
        onClick={() => { expand(!open); if (!open) void refresh() }}>{open ? '收起规则' : '管理本只规则'}</button>
    </div>
    {open && <>
      <p>规则只用于这只精灵的当前形象。关闭场景或将空闲间隔设为 0 时，对应规则也会暂停。未启用规则的场景沿用下方设置。</p>
      {disabled && <p role="alert">请先启用精灵并保存形象，再编辑该形象的规则。</p>}
      {problem && <p role="alert">{problem}</p>}
      {message && <p role="status">{message}</p>}
      {busy && <p role="status">正在同步规则…</p>}
      {(stale || !view && !busy) && <div className="fs-row">
        {stale && <span>目录或档案已更新</span>}
        <button type="button" disabled={busy} onClick={() => void refresh()}>重新读取并核对</button>
      </div>}
      {view && !editing && <>
        {roster && scenes && !disabled && !busy && !stale && <CopyRule key={scenes.join('/')} pet={pet}
          roster={roster} view={view} accepts={inScope} create={start} />}
        {!rows.length && <p>还没有为这只精灵启用规则。</p>}
        <small>形象 {view.appearanceId} · 目录修订 {view.revision}</small>
        <div className="published-list">
          {rows.map(r => <button type="button" key={r.ruleId} disabled={busy || disabled}
            onClick={() => start(r)}>
            <b>{eventLabel(r.event)} · {view.items.get(reference(r))?.name ?? '动作缺失或入口停用'}</b>
            <small>{r.enabled ? '已启用' : '已停用'} · 优先级 {r.priority} · 权重 {r.weight} · {reference(r)}</small>
          </button>)}
        </div>
        <div className="fs-row">
          <button type="button" disabled={busy || disabled || !view.items.size || stale}
            onClick={() => {
              const rule = newRule(pet, view)
              if (!inScope(rule.event) && choices[0]) {
                rule.event = choices[0].event
                rule.afterMs = 0
                rule.cooldownMs = 0
              }
              start(rule)
            }}>添加动作规则</button>
          {templates.length > 0 && <select aria-label="从已发布模板添加" value=""
            disabled={busy || disabled || stale} onChange={event => {
              const template = templates.find(t => reference(t) === event.target.value)
              if (template) start(newRule(pet, view, template))
            }}>
            <option value="">从已发布模板添加…</option>
            {templates.map(t => <option key={reference(t)} value={reference(t)}>{t.name} · {t.sourceId}</option>)}
          </select>}
        </div>
      </>}
      {view && editing && !inScope(editing.event) && <p role="status">已保留其他分类的规则草稿，请返回原分类或「行为规则」继续。</p>}
      {view && editing && inScope(editing.event) && <>
        {compare && <p role="status">已保留草稿。{current
          ? '当前保存的是 ' + eventLabel(current.event) + ' · ' + reference(current) + ' · 权重 ' + current.weight
          : '当前无同编号规则'}。请核对后再保存。</p>}
        <fieldset className="published-edit" disabled={busy || disabled}>
          <label>事件<select value={editing.event} onChange={e => update({ event: e.target.value,
            afterMs: e.target.value === 'pet.idle' ? 90_000 : 0 })}>
            {choices.map(({ event, label }) => <option key={event} value={event}>{label}</option>)}
            {editing.event === 'pet.arrive' && <option value="pet.arrive">到达</option>}
          </select></label>
          <label className="published-action">单宠动作<select value={key} onChange={e => {
            const item = view.items.get(e.target.value)
            if (item) update({ actionId: item.actionId, sourceId: item.sourceId })
          }}>
            {missing && <option value={key}>动作缺失 · {key}</option>}
            {[...view.items].map(([id, item]) => <option key={id} value={id}>{item.name} · {id}</option>)}
          </select></label>
          {numbers.map(([field, label, min, max]) => <label key={field}>{label}
            <input type="number" value={Number.isFinite(editing[field]) ? editing[field] : ''}
              disabled={field === 'afterMs' && editing.event !== 'pet.idle'} min={min} max={max} step={1}
              onChange={e => update({ [field]: e.target.valueAsNumber })} />
          </label>)}
          <label>参与条件<select value={editing.condition ?? 'always'}
            onChange={e => update({ condition: e.target.value as RuleOverride['condition'] })}>
            <option value="always">满足场景条件</option><option value="alone">独处时</option>
            {(editing.condition === 'near' || editing.condition === 'familiar') &&
              <option value={editing.condition}>需要相遇信号</option>}
          </select></label>
          <label className="fs-check"><input type="checkbox" checked={editing.enabled} onChange={e => update({ enabled: e.target.checked })} />启用这条规则</label>
          <label className="fs-check"><input type="checkbox" checked={editing.allowFallback}
            onChange={e => update({ allowFallback: e.target.checked })} />允许使用替代动作</label>
        </fieldset>
        <p>先选优先级最高的可用动作，再按权重抽取。同一动作按较小的顺序值保留一份。</p>
        {error && <p role="alert">{error}</p>}
        {missing && <p role="alert">引用 {key} 已缺失或停用。可以停用规则、移除或改选动作。</p>}
        <div className="fs-row published-save">
          <button type="button" disabled={busy || disabled || !!error || !!stale || !!missing && editing.enabled}
            onClick={() => void save()}>{compare ? '核对后保存这条规则' : '保存这条规则'}</button>
          <button type="button" disabled={busy} onClick={() => start()}>放弃规则草稿</button>
          {current && <button type="button" disabled={busy || disabled || !!stale}
            onClick={() => remove ? void save(true) : confirm(true)}>{remove ? '确认移除这条规则' : '移除规则'}</button>}
        </div>
      </>}
    </>}
  </section>
}

function CopyRule({ pet, view, roster, accepts, create }: {
  pet: Profile
  view: RuleView
  roster: Profile[]
  accepts(event: string): boolean
  create(rule: RuleOverride): void
}) {
  const [from, choose] = useState('')
  const [result, show] = useState<{ source: Profile; rules?: RuleOverride[] }>()
  const [selected, check] = useState('')
  const [availability, setAvailability] = useState<{
    candidate: RuleOverride; target: Profile; revision: number; message: string; ready: boolean
  }>()
  const others = roster.filter(p => p.enabled && p.id !== pet.id)
  const source = others.find(p => p.id === from)
  const current = source && result?.source.id === source.id && result.source.revision === source.revision &&
    lookKey(source) === lookKey(result.source) ? result : undefined
  const eligible = current?.rules?.filter(r => accepts(r.event)) ?? []
  const candidate = eligible.find(r => r.ruleId === selected)
  const item = candidate && view.items.get(reference(candidate))
  useEffect(() => {
    if (!source) return
    let live = true
    void getRuleView(source).then(other => {
      if (live) show({ source, rules: other.revision === view.revision ? other.rules : undefined })
    }).catch(() => { if (live) show({ source }) })
    return () => { live = false }
  }, [source, view.revision])
  useEffect(() => {
    if (!item || !candidate) return
    let live = true
    const identity = { candidate, target: pet, revision: view.revision }
    void prepareSingle(item, pet, 'rule', candidate.allowFallback,
      (target, library, action) => resolveSingle(target, library, action, view.revision))
      .then(plan => {
        if (live) setAvailability({ ...identity, ready: true, message: (plan.substitute ? '允许替代 · ' : '可用 · ') +
          plan.actionId + ' · 目录修订 ' + view.revision })
      }).catch(() => {
        if (live) setAvailability({ ...identity, ready: false, message: '此形象缺少必要素材，请在形象页补充映射。' })
      })
    return () => { live = false }
  }, [item, candidate, pet, view.revision])
  if (!others.length) return null
  const verdict = candidate && item && availability?.candidate === candidate && availability.target === pet &&
    availability.revision === view.revision ? availability : undefined
  return <details className="action-copy">
    <summary>从其他原件复制一条动作库规则</summary>
    <label>规则来源<select value={source?.id ?? ''} onChange={e => {
      choose(e.target.value); show(undefined); check(''); setAvailability(undefined)
    }}>
      <option value="">选择原件…</option>
      {others.map(p => <option key={p.id} value={p.id}>{petLabel(p, roster)}</option>)}
    </select></label>
    {source && (!current ? <p>正在读取来源…</p> : !current.rules ? <p>目录变化或读取失败，请重新读取。</p>
      : !eligible.length ? <p>该原件在本类没有规则。</p> :
      <label>来源规则<select value={candidate?.ruleId ?? ''} onChange={e => {
        check(e.target.value); setAvailability(undefined)
      }}>
        <option value="">选择动作…</option>
        {eligible.map(r => <option key={r.ruleId} value={r.ruleId}>{eventLabel(r.event)} · {reference(r)} · {r.ruleId}</option>)}
      </select></label>)}
    {candidate && <>
      <p>新增一条停用草稿 · 权重 {candidate.weight} · 冷却 {candidate.cooldownMs} 毫秒。保留已有规则和权限。</p>
      <p>{item ? verdict?.message ?? '正在检查素材…' : '动作已下架或入口不可用'}</p>
      <button type="button" disabled={!verdict?.ready} onClick={() => create({
        ...candidate, petId: pet.id, appearanceId: lookKey(pet), enabled: false,
        ruleId: ('local:r' + newId().replaceAll('-', '').slice(0, 24)) as RuleOverride['ruleId'],
      })}>核对后新建草稿</button>
    </>}
  </details>
}
