import { useEffect, useState } from 'react'
import type { ActionId, ActionLibrary, ActionRule } from '../../appearance/actionProtocol'
import { events, conditions, ruleTargets } from './builder'
import { NumberField, type Change } from './Fields'
import { tryRules, type Trial } from './ruleTrial'

export function RuleEditor({ rule, library, change }: {
  rule: ActionRule; library: ActionLibrary; change: Change<ActionRule>
}) {
  const [trial, setTrial] = useState<Omit<Trial, 'event'>>({
    elapsed: 90_000, sinceLast: 90_000, near: false, familiar: false, alone: true, busy: false,
  })
  const choices = ruleTargets(library)
  const [results, show] = useState<Awaited<ReturnType<typeof tryRules>>>()
  const [notice, tell] = useState('')
  useEffect(() => {
    let active = true
    show(undefined)
    tell('')
    const timer = window.setTimeout(() => {
      void tryRules(library, { event:rule.event, ...trial }).then(rows => {
        if (!active) return
        if (rows) show(rows)
        else tell('未连接 Rust 行为内核，仍可编辑。请在桌面工作台试算规则。')
      }, () => { if (active) tell('暂时无法试算，请检查规则。') })
    },120)
    return () => { active = false; window.clearTimeout(timer) }
  },[library, rule.event, trial])
  return <>
    <div className="fs-fields">
      <label>触发事件<select value={rule.event} onChange={event => change(next => { next.event = event.target.value })}>
        {!Object.hasOwn(events, rule.event) && <option value={rule.event}>{rule.event} · 未注册</option>}
        {Object.entries(events).map(([key, label]) => <option key={key} value={key}>{label} · {key}</option>)}
      </select></label>
      <label>附加条件<select value={rule.condition ?? 'always'}
        onChange={event => change(next => { next.condition = event.target.value as ActionRule['condition'] })}>
        {Object.entries(conditions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>目标动作<select value={rule.action} onChange={event => change(next => { next.action = event.target.value as ActionId })}>
        {!choices.some(c => c.id === rule.action) && <option value={rule.action}>需要复核 · {rule.action}</option>}
        {choices.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
      </select></label>
      <NumberField label="规则优先级" min={-1000} max={1000} value={rule.priority ?? 0}
        change={n => change(next => { next.priority = n })} />
      <NumberField label="规则权重" max={1000} value={rule.weight ?? 1} change={n => change(next => { next.weight = n })} />
      <NumberField label="等待（毫秒）" max={86400000} value={rule.afterMs ?? 0} change={n => change(next => { next.afterMs = n })} />
      <NumberField label="冷却（毫秒）" max={86400000} value={rule.cooldownMs ?? 0}
        change={n => change(next => { next.cooldownMs = n })} />
    </div>
    <p>模板不会启用任何精灵的互动权限。在精灵卡片的「互动 → 行为规则」中逐只管理。</p>
    <section className="as-card" aria-label="规则试算">
      <strong>规则试算 · {events[rule.event as keyof typeof events] ?? rule.event}</strong>
      <p>仅使用下方模拟条件，查看本库哪些规则会参与选择。试算不会写入历史和冷却记录。</p>
      <div className="fs-fields">
        <NumberField label="已等待（毫秒）" max={86400000} value={trial.elapsed}
          change={elapsed => setTrial({ ...trial, elapsed })} />
        <NumberField label="距上次触发（毫秒）" max={86400000} value={trial.sinceLast}
          change={sinceLast => setTrial({ ...trial, sinceLast })} />
      </div>
      <div className="fs-row">
        {(['near', 'familiar', 'alone', 'busy'] as const).map(key => <label className="fs-check" key={key}>
          <input type="checkbox" checked={trial[key]} onChange={e => setTrial({ ...trial, [key]: e.target.checked })} />
          {key === 'busy' ? '忙碌' : conditions[key]}
        </label>)}
      </div>
      {notice && <p role="status">{notice}</p>}
      <ul aria-live="polite">{results?.map(item => <li key={item.rule.id}>
        {item.rule.name} · {item.reason || '可参与，权重 ' + (item.rule.weight ?? 1)}
      </li>)}</ul>
    </section>
  </>
}
