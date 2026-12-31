import { useEffect, useState, type ReactNode } from 'react'
import { actionNames, actionPose } from '../appearance/actions'
import { Fairy } from '../appearance/Fairy'
import { queryCatalog, type CatalogItem } from '../appearance/catalog'
import { beatAt, permitted as playable, reference } from '../runtime/single'
import { petLabel, shortId, type Profile } from '../profiles/model'
import type { Settings } from '../social/model'
import { RestFields } from './RestFields'
import { breakDefaults, cards, fresh, ornaments, permitted, schedules, valid, type Plan } from './clock'
import { resolve, type Calendar } from './runtime'
import './calendar.css'

function Preview({ plan, pets }: { plan: Plan; pets: Profile[] }) {
  const [scene, set] = useState<Awaited<ReturnType<typeof resolve>>>()
  const [time, seek] = useState(0)
  useEffect(() => {
    let active = true
    void resolve(plan, pets).then(result => { if (active) set(result) }).catch(() => { if (active) set([]) })
    return () => { active = false }
  }, [plan, pets])
  useEffect(() => {
    if (!scene?.some(p => p.sequence)) return
    const start = Date.now()
    const max = Math.max(...scene.map(p => p.sequence?.duration ?? 0))
    const timer = window.setInterval(() => {
      seek(Math.min(Date.now() - start, max - 1))
      if (Date.now() - start >= max) window.clearInterval(timer)
    }, 100)
    return () => window.clearInterval(timer)
  }, [scene])
  if (scene && !scene.length && plan.rest) return <p>{plan.message}（动作不可用，将显示气泡）</p>
  if (!scene?.length) return <p>{scene ? '当前形象无法演出，请换个动作。' : '正在核对动作…'}</p>
  return <div className="calendar-stage">{scene.map(({ id, sequence }) => {
    const pet = pets.find(p => p.id === id)
    if (!pet) return null
    const beat = sequence && beatAt(sequence, time)
    const action = plan.rest?.bubble ? 'idle' : sequence ? beat?.action ?? 'idle' : plan.action
    return <div key={id}><Fairy target="home" instanceId={id} pose={actionPose(action)} action={action}
      sourceId={sequence?.sourceId} size={88} appearance={pet.appearance} revision={pet.revision}
      packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} />
      {!plan.rest?.bubble && plan.ornament !== 'none' && <i>{ornaments[plan.ornament]}</i>}
      <span>{beat?.message ?? plan.message}</span></div>
  })}</div>
}

const labels = { story: '合演剧情', paper: '接纸团', counter: '回应', carry: '搭载', greet: '打招呼' }
function nextTime(p: Plan, settings?: Settings) {
  if (!permitted(p, settings)) return '关系不可用，已暂停'
  if (!p.enabled) return '已停用'
  if (p.waiting) return '正在等待空闲'
  if (p.nextAt) return '下次 ' + new Date(p.nextAt).toLocaleString()
  return p.waiting === false ? '已结束' : '按本机时间安排'
}
export function CalendarPanel({ diary, pets, settings, program, filter }: {
  filter?: { pet: string; source: 'calendar' | 'rest'; focus?: string }
  diary: Calendar; pets: Profile[]; settings?: Settings; program?: (plan: Plan, close: () => void) => ReactNode
}) {
  const { book, solo, save } = diary
  const plans = book?.plans.filter(p => !filter || ((p.target === filter.pet || p.partner === filter.pet) &&
    (p.kind === 'rest') === (filter.source === 'rest'))) ?? []
  const initial = plans.find(p => p.id === filter?.focus)
  const [draft, set] = useState(initial)
  const [base, setBase] = useState(initial)
  const [preview, show] = useState<Plan>()
  const [message, notify] = useState('')
  const [plays, stages] = useState<CatalogItem[]>([])
  const [items, list] = useState<CatalogItem[]>([])
  useEffect(() => {
    if (solo || !draft) return
    let active = true
    if (program) void queryCatalog({ entry: 'demo' }).then(view => {
      if (active) stages(view.items.filter(i => !i.reason && i.kind === 'composite' && !!i.composite))
    }).catch(() => {})
    void queryCatalog({ entry: 'rule', slots: 1 }).then(view => {
      if (active) list(view.items.filter(i => playable(i, 'rule') && i.sourceKind !== 'builtin'))
    }).catch(() => {})
    return () => { active = false }
  }, [!!draft, solo])
  const enabled = pets.filter(p => p.enabled)
  const present = (id: string) => enabled.some(p => p.id === id)
  const missingTarget = draft && !present(draft.target)
  const choices = draft && cards(settings, draft.target).filter(c => present(c.partner))
  const missingCard = draft?.partner && !choices?.some(c => c.partner === draft.partner && c.event === draft.event)
  const available = plays.filter(p => p.slots === (draft?.partner ? 2 : 1))
  const ready = draft && !missingTarget && !missingCard && valid(draft, solo) && permitted(draft, settings) &&
    (!draft.program || available.some(p => reference(p) === draft.action))
  useEffect(() => {
    if (!ready) show(undefined)
  }, [ready])
  if (diary.failed) return <p role="status">本机日历暂不可用，提醒已暂停。请检查存储权限后重新打开。</p>
  if (!book) return <p role="status">正在读取本机日历…</p>
  const missed = plans.find(p => p.id === book.missed?.id)
  function change(diff: Partial<Plan>) {
    if (draft) set({ ...draft, ...diff, through: undefined, nextAt: undefined, waiting: undefined })
    show(undefined)
    notify('')
  }
  async function finish(id: string, value?: Plan, editing = false) {
    if (base && draft?.id === id && editing && JSON.stringify(base) !==
      JSON.stringify(book!.plans.find(p => p.id === id))) {
      notify('安排已更新，请取消草稿并重新打开。')
      return
    }
    if (!await save(id, value)) { notify('保存失败，日历可能已有更新，请核对。'); return }
    show(undefined)
    set(undefined)
    setBase(undefined)
    notify('')
  }
  function name(id: string) {
    const pet = pets.find(p => p.id === id)
    return pet ? petLabel(pet, pets) + (pet.enabled ? '' : '（已停用）') : '精灵不可用 · ' + shortId(id)
  }
  return <details className="calendar" open={filter ? true : undefined} onKeyDown={event => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
  }}>
    <summary>{filter?.source === 'rest' ? '周期休息' : '精灵日历'} · {plans.length} 项{missed && ' · 有错过的提醒'}</summary>
    {!diary.native && <p role="status">浏览器仅可编辑草稿和预演。请使用桌面版保存日历并接收定时提醒。</p>}
    <p>只保存在本机。按本地时间安排，倒计时从保存起算。不会唤起已收回的精灵，错过的演出不会补播。</p>
    {missed && book.missed && <p role="status">最近错过 · {new Date(book.missed.at).toLocaleString()} · {missed.message}
      <button type="button" onClick={async () => { if (!await diary.dismiss()) notify('保存失败，请核对日历。') }}>知道了</button></p>}
    {plans.map(p => <div key={p.id} className="calendar-entry">
      <span>{name(p.target)}{p.partner && ' 与 ' + name(p.partner)} · {schedules[p.kind]} · {p.message}
        <small>{p.rest && '每 ' + p.minutes + ' 分钟 · '}{p.rest?.bubble ? '气泡' : p.program ? '剧目 · ' + p.action :
          actionNames[p.action as keyof typeof actionNames] ?? p.action} · {nextTime(p, settings)}</small></span>
      <button type="button" onClick={() => { setBase(p); set(p); show(undefined); notify('') }}>修改</button>
      <button type="button" onClick={() => finish(p.id, { ...p, enabled: !p.enabled })}>{p.enabled ? '停用' : '启用'}</button>
      <button type="button" onClick={() => finish(p.id)}>删除</button>
    </div>)}
    {!draft && <button type="button" disabled={!enabled.length || book.plans.length >= 64} onClick={() => set({
      ...fresh(filter?.pet ?? enabled[0]!.id, Date.now()), id: crypto.randomUUID(),
      ...(filter?.source === 'rest' ? breakDefaults() : {}),
    })}>{filter?.source === 'rest' ? '新建周期休息' : '新建安排'}</button>}
    {draft && <fieldset>
      <legend>本机安排</legend>
      <label>精灵<select value={draft.target} onChange={e => change({ target: e.target.value, partner: '', event: '' })}>
        {missingTarget && <option disabled value={draft.target}>{name(draft.target)}</option>}
        {enabled.map(p => <option key={p.id} value={p.id}>{name(p.id)}</option>)}</select></label>
      <label>周期<select value={draft.kind} onChange={e => change({
        ...(e.target.value === 'rest' ? { ...breakDefaults(), program: false, action: 'happy' } : { kind: e.target.value as Plan['kind'], rest: undefined }),
        date: e.target.value === 'birthday' ? '' : draft.date || fresh(draft.target, Date.now()).date, partner: '', event: '' })}>
        {Object.entries(schedules).map(([id, text]) => (!solo || id !== 'bond') && <option key={id} value={id}>{text}</option>)}</select></label>
      {draft.kind === 'bond' && <label>首次合作<select value={draft.partner + '/' + draft.event} onChange={e => {
        const c = choices?.find(v => v.partner + '/' + v.event === e.target.value)
        change({ partner: c?.partner ?? '', event: c?.event ?? '' })
      }}><option value="/">请选择获准保存的纪念卡</option>
        {missingCard && <option disabled value={draft.partner + '/' + draft.event}>原纪念卡不可用</option>}
        {choices?.map(c => <option key={c.partner + c.event} value={c.partner + '/' + c.event}>
          {name(c.partner)} · {labels[c.event as keyof typeof labels] ?? c.event} · {c.date}</option>)}</select></label>}
      {['once', 'holiday', 'birthday', 'yearly'].includes(draft.kind) && <label>{draft.kind === 'once' ? '日期' : '日期（每年取月日）'}
        <input type="date" value={draft.date} onChange={e => change({ date: e.target.value })} /></label>}
      {draft.kind === 'weekly' && <label>星期<select value={draft.weekday} onChange={e => change({ weekday: Number(e.target.value) })}>
        {[...'日一二三四五六'].map((day, i) => <option key={i} value={i}>{day}</option>)}</select></label>}
      {draft.rest ? <RestFields rest={draft.rest} minutes={draft.minutes} solo={solo} change={change} />
        : draft.kind === 'delay'
        ? <label>倒计时（分钟）<input type="number" min={1} max={525600} value={draft.minutes} onChange={e => change({ minutes: Number(e.target.value) })} /></label>
        : <label>时刻<input type="time" value={draft.time} onChange={e => change({ time: e.target.value })} /></label>}
      <label>等待空闲（1–120 分钟）<input type="number" min={1} max={120} value={draft.window}
        onChange={e => change({ window: Number(e.target.value) })} /></label>
      <label>{draft.program ? '本机备注' : '台词'}<input maxLength={160} value={draft.message} onChange={e => change({ message: e.target.value })} /></label>
      {!draft.rest?.bubble && <>
      <label>动作<select value={(draft.program ? 'play:' : '') + draft.action} onChange={e => {
        const key = e.target.value
        change({ action: key.replace(/^play:/, ''), program: key.startsWith('play:') })
      }}>
        {Object.entries(actionNames).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        {items.map(i => <option key={reference(i)} value={reference(i)}>{i.name} · {i.sourceId}</option>)}
        {!draft.program && !Object.hasOwn(actionNames, draft.action) && !items.some(i => reference(i) === draft.action) &&
          <option value={draft.action} disabled>{draft.action}（不可用，将显示气泡）</option>}
        {draft.program && !available.some(i => reference(i) === draft.action) &&
          <option value={'play:' + draft.action} disabled>{draft.action}（剧目不可用）</option>}
        {!draft.rest && available.map(i => <option key={'play:' + reference(i)} value={'play:' + reference(i)}>剧目 · {i.name} · {i.sourceId}</option>)}
      </select></label>
      {draft.program ? <small>剧目使用已发布的对白和道具。预演走默认路径，不记入日历。</small> : <label>临时装扮<select value={draft.ornament} onChange={e => change({ ornament: e.target.value as Plan['ornament'] })}>
        {Object.entries(ornaments).map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>
      }
      </>}
      <label><input type="checkbox" checked={draft.digest} onChange={e => change({ digest: e.target.checked })} />保留最近一次错过提醒</label>
      {missingTarget ? <small role="status">原精灵不可用，请重新启用或选择其他精灵。</small>
        : missingCard ? <small role="status">伙伴或纪念卡不可用，请恢复后重试或另选纪念卡。</small>
          : <small>{ready ? nextTime(draft, settings) : '请填入台词并核对对象、时间和范围。'}</small>}
      <button type="button" disabled={!ready} onClick={() => show({ ...draft })}>预演安排</button>
      <button type="button" disabled={!ready || !diary.native} onClick={() => void finish(draft.id, draft, true)}>保存安排</button>
      <button type="button" onClick={() => { show(undefined); set(undefined); setBase(undefined) }}>取消</button>
    </fieldset>}
    {ready && preview && (preview.program ? program?.(preview, () => show(undefined)) : <Preview plan={preview} pets={pets} />)}
    {message && <p role="alert">{message}</p>}
  </details>
}
