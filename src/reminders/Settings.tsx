import { useState } from 'react'
import { actionNames, type Action } from '../appearance/actions'
import { permitted, schedules, type Plan } from '../calendar/clock'
import type { Calendar } from '../calendar/runtime'
import { petLabel, shortId, type Profile } from '../profiles/model'
import { sourceNames, type SourceId } from '../quota/api'
import { fresh, type View } from '../quota/monitor'
import type { Routing } from '../panels/quota/routing'
import type { Settings } from '../social/model'
import type { Status } from './client'
import { modes, standard, type Preferences, type Presentation } from './rules'
import './settings.css'

const sources = { quota: '额度', calendar: '日历', rest: '周期休息', monitor: '电脑指标' }
type Kind = keyof typeof sources
export type Focus = { source: Kind; plan?: string }
export type Receipts = Partial<Record<SourceId, Status>>
export interface Center {
  prefs: Preferences
  roster: Profile[]
  routing?: Routing
  diary: Calendar
  views: Partial<Record<SourceId, View>>
  receipts: Receipts
  quiet: boolean
  open: string[]
  settings?: Settings
  blocked: string[]
}

function name(id: string, { roster }: Center) {
  const pet = roster.find(p => p.id === id)
  return pet ? petLabel(pet, roster) : '精灵不可用 · ' + shortId(id)
}

const levels = { low: '低额', urgent: '紧急', empty: '用尽', restored: '恢复' }
function result(center: Center, source: SourceId) {
  const status = center.receipts[source]
  if (!status || !fresh(center.views[source])) return
  const { level, by, silent, waiting, skipped } = status
  const blocked = skipped?.length ? ' · 未接收 ' + skipped.map(id => name(id, center)).join('、') : ''
  return levels[level] + (silent ? '已静默' : waiting ? '待送达' :
    '已送达' + (by ? ' · ' + name(by, center) : '')) + blocked
}

function sourceFor(center: Center, pet: Profile) {
  return center.routing?.pref.selected[pet.id] ?? pet.runtime
}

function quotaInfo(pet: Profile, center: Center) {
  const { routing, views, prefs } = center
  const choice = sourceFor(center, pet)
  const source = choice === 'off' || choice === 'unbound' ? undefined : choice
  const view = source && views[source]
  const mode = prefs.rules.quota[pet.id]?.mode ?? standard.mode
  const wallet = source === 'dsh'
  const disabled = source && routing?.pref.disabled.includes(source)
  const enabled = !!source && !disabled && !wallet && pet.alerts && mode !== 'display'
  const reason = !source ? choice === 'off' ? '隐藏读数' : '未绑定'
    : disabled ? '来源停用' : wallet && !(pet.dshEnabled && pet.dshBalance) ? '钱包授权缺失'
    : routing && !routing.source(pet) ? '授权缺失或未检测到来源' : view?.error ? view.error + (view.snapshot ? ' · 数据过期' : '')
    : view?.busy ? '查询中' : fresh(view) ? result(center, source) ?? '读数有效'
    : view?.snapshot ? '数据过期' : '等待读数'
  const assigned = center.roster.filter(p => p.enabled && sourceFor(center, p) === choice)
  const role = source ? routing?.order[source]?.indexOf(pet.id) ?? -1 : -1
  const status = [source && sourceNames[source], wallet ? '仅显示' : !pet.alerts ? '提醒关闭' :
    modes[mode], enabled && (role < 0 ? '未入选' : role ? '候补' : '首选'), reason].filter(Boolean).join(' · ')
  return { source, wallet, assigned, enabled, status }
}

function CalendarState({ plan, center }: { plan: Plan; center: Center }) {
  const { open, settings } = center
  const target = [plan.target, plan.partner].filter(Boolean)
  const through = plan.through && plan.kind === 'delay' ? new Date(Number(plan.through)).toLocaleString() : plan.through
  return <span>{schedules[plan.kind]} · {plan.message} · {plan.enabled ? '已启用' : '已停用'}
    {plan.partner && ' · 合演 ' + name(plan.partner, center)}
    {plan.enabled && (!permitted(plan, settings) ? ' · 关系授权缺失'
      : target.some(id => !open.includes(id)) ? ' · 目标未出场' : '')}
    {plan.through && (plan.delivered === false ? ' · 已错过' : plan.delivered ? ' · 已送达' : ' · 已处理') + ' ' + through}
  </span>
}

function condition(pet: Profile, center: Center) {
  if (center.quiet) return ' · 勿扰'
  if (center.settings?.config.pets[pet.id]?.paused) return ' · 已暂停'
  if (center.blocked.includes(pet.id)) return ' · 忙碌'
  return center.open.includes(pet.id) ? ' · 在桌面' : ' · 仅小屋'
}

export function ReminderOverview({ center, edit }: {
  center: Center; edit: (pet: Profile, focus: Focus) => void
}) {
  const [filter, set] = useState({ source: '', target: '', state: '' })
  const rows = center.roster.filter(p => p.enabled && (!filter.target || p.id === filter.target)).flatMap(pet => {
    const quota = quotaInfo(pet, center)
    const plans = center.diary.book?.plans.filter(p => p.target === pet.id) ?? []
    const items: (Focus & { enabled: boolean; summary: React.ReactNode })[] = [
      { source: 'quota', enabled: quota.enabled, summary: quota.status },
      ...plans.map(plan => ({ source: 'calendar' as const, plan: plan.id, enabled: plan.enabled,
        summary: <CalendarState plan={plan} center={center} /> })),
      ...(!plans.length ? [{ source: 'calendar' as const, enabled: false, summary: '未安排' }] : []),
      { source: 'rest', enabled: false, summary: '周期休息尚未接入' },
      { source: 'monitor', enabled: false, summary: '指标提醒尚未接入' },
    ]
    return items.filter(row => (!filter.source || row.source === filter.source) &&
      (!filter.state || row.enabled === (filter.state === 'on'))).map(row => {
      const focus = { source: row.source, plan: row.plan }
      return <li key={JSON.stringify([pet.id, focus])}>
        <span>{name(pet.id, center)} · {sources[focus.source]}{condition(pet, center)}
          <small>{row.summary}</small></span>
        <button type="button" aria-label={name(pet.id, center) + '的' + sources[focus.source] + '规则'}
          onClick={() => edit(pet, focus)}>查看规则</button>
      </li>
    })
  })
  return <details className="reminder-overview">
    <summary>提醒总览 · {rows.length} 条</summary>
    <div className="balance-choices">
      <label>提醒来源<select value={filter.source} onChange={e => set({ ...filter, source: e.target.value })}>
        <option value="">全部来源</option>
        {Object.entries(sources).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>按精灵筛选<select value={filter.target} onChange={e => set({ ...filter, target: e.target.value })}>
        <option value="">全部精灵</option>
        {center.roster.filter(p => p.enabled).map(p => <option key={p.id} value={p.id}>{name(p.id, center)}</option>)}
      </select></label>
      <label>启停状态<select value={filter.state} onChange={e => set({ ...filter, state: e.target.value })}>
        <option value="">全部状态</option><option value="on">已启用</option><option value="off">已关闭</option>
      </select></label>
    </div>
    <ul>{rows}</ul>
    {!rows.length && <p>当前筛选没有提醒规则。</p>}
  </details>
}

function ActionSelect({ label, value, change }: { label: string; value?: string; change: (value?: Action) => void }) {
  return <label>{label}<select value={value ?? ''} onChange={e => change((e.target.value || undefined) as Action | undefined)}>
    <option value="">按档位自动</option>
    {Object.entries(actionNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select></label>
}

export function QuotaExpression({ center, pet }: { center: Center; pet: Profile }) {
  const { prefs } = center
  const { source, wallet, assigned, status } = quotaInfo(pet, center)
  const settings = prefs.rules.quota[pet.id] ?? standard
  const update = (patch: Partial<Presentation>) => prefs.present(pet.id, { ...settings, ...patch })
  const route = source && prefs.rules.routes[source]
  const primary = route?.primary
  const backup = route?.backup
  return <div className="reminder-expression">
    <p>{status}{condition(pet, center)}</p>
    {prefs.error && <p role={prefs.unavailable ? undefined : 'alert'}>{prefs.error}</p>}
    {!wallet && <fieldset disabled={prefs.failed}>
      <legend>本机播报 · 即时保存 · 版本 {prefs.rules.revision}</legend>
      {source && <div className="balance-choices">
        {(['primary', 'backup'] as const).map(role => {
          const target = route?.[role]
          return <label key={role}>{role === 'primary' ? '首选精灵' : '候补精灵'}
            <select value={target ?? ''} onChange={e => {
              const id = e.target.value || undefined
              prefs.route(source, role === 'primary'
                ? { primary: id, backup: id && backup === id ? primary : backup }
                : { primary: id && primary === id ? undefined : primary, backup: id })
            }}>
              <option value="">自动 · 名单顺序</option>
              {role === 'backup' && <option value="none">不转交</option>}
              {target && target !== 'none' && !assigned.some(p => p.id === target) &&
                <option value={target} disabled>{name(target, center)}（不可用）</option>}
              {assigned.map(p => <option key={p.id} value={p.id}>{name(p.id, center)}
                {!p.alerts ? '（提醒关闭）' : prefs.rules.quota[p.id]?.mode === 'display' ? '（仅显示）' : ''}</option>)}
            </select>
          </label>
        })}
      </div>}
      <p>首选与候补按来源共用。只会交给绑定同一来源、开启提醒且空闲的精灵。退到托盘时还需已出场。</p>
      <div className="balance-choices">
        <label>本只额度表现<select value={settings.mode} onChange={e => update({ mode: e.target.value as Presentation['mode'] })}>
          {Object.entries(modes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select></label>
        {settings.mode === 'motion' && <>
          <ActionSelect label="触发动作" value={settings.trigger} change={trigger => update({ trigger })} />
          {!settings.silent && <ActionSelect label="恢复动作" value={settings.recovery} change={recovery => update({ recovery })} />}
        </>}
        {settings.mode !== 'display' && <>
          <label><input type="checkbox" checked={settings.silent} onChange={e => update({ silent: e.target.checked })} />恢复时静默</label>
          <label><input type="checkbox" checked={settings.voice} onChange={e => update({ voice: e.target.checked })} />本机语音提示</label>
        </>}
      </div>
      {settings.voice && settings.mode !== 'display' && <p>仅在小屋可见、启用本机音色且未静音时朗读简短提示。忙碌、录音或已过时的语音不补播。</p>}
    </fieldset>}
  </div>
}

function CalendarRule({ plan, center }: { plan: Plan; center: Center }) {
  const [failed, set] = useState(false)
  function update(patch: Partial<Plan>) {
    void center.diary.save(plan.id, { ...plan, ...patch }).then(saved => set(!saved))
  }
  return <div className="reminder-plan">
    <CalendarState plan={plan} center={center} />
    <div className="balance-choices">
      <label><input type="checkbox" checked={plan.enabled}
        onChange={e => update({ enabled: e.target.checked })} />启用安排</label>
      {plan.program ? <span>剧目 · {plan.action}</span> :
        <label>日历动作<select value={plan.action} onChange={e => update({ action: e.target.value })}>
          {!Object.hasOwn(actionNames, plan.action) && <option value={plan.action}>{plan.action}</option>}
          {Object.entries(actionNames).map(([id, title]) => <option value={id} key={id}>{title}</option>)}
        </select></label>}
    </div>
    {failed && <p role="alert">安排有更新或保存失败，请核对后再试。</p>}
  </div>
}

export function PetReminders({ center, pet, focus, quota }: {
  center: Center; pet: Profile; focus?: Focus; quota: React.ReactNode
}) {
  const [kind, choose] = useState<Kind>(focus?.source ?? 'quota')
  const plans = center.diary.book?.plans.filter(p => p.target === pet.id || p.partner === pet.id) ?? []
  return <section className="reminder-target">
    <div className="balance-choices">
      <label>本只提醒来源<select value={kind} onChange={e => choose(e.target.value as Kind)}>
        {Object.entries(sources).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>
    </div>
    {kind === 'quota' && <>{quota}<QuotaExpression center={center} pet={pet} /></>}
    {kind === 'calendar' && <>
      <p>安排即时保存。不转交私人内容。完整时间与节目在「提醒设置 → 日历与定时提醒」编辑。</p>
      {plans.map(p => <details key={p.id} open={p.id === focus?.plan || plans.length === 1}>
        <summary>{name(p.target, center)} · {p.message}</summary>
        {p.target === pet.id ? <CalendarRule plan={p} center={center} /> : <CalendarState plan={p} center={center} />}
      </details>)}
      {!plans.length && <p>{center.diary.book ? '本只没有日历安排。' : '无法读取本机日历。'}</p>}
    </>}
    {kind === 'rest' && <p>周期休息尚未接入。一次性倒计时可在日历中设置。</p>}
    {kind === 'monitor' && <p>电脑指标提醒尚未接入。此页不会启动采样。</p>}
  </section>
}
