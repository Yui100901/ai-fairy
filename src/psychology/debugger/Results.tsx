import { emotionKeys, traitKeys, type PsychologyModule } from '../config'
import { needKeys } from '../protocol'
import type { Snapshot } from '../repository'
import { emotions, events, needs, number, percent, reason, traits } from './labels'
import type { TrialResult, Readout } from './runTrial'

const activities = {awake:'清醒', sleep:'休息中', offline:'离线'}

function estimate(ms: number | null) {
  if (ms === null) return '当前状态下无法到达'
  if (ms < 1000) return '预计不足 1 秒'
  return ms < 60_000 ? '预计 ' + number(ms / 1000) + ' 秒' : '预计 ' + number(ms / 60_000) + ' 分钟'
}

export function Readings({state, config, snapshot}: {state: Readout; config: PsychologyModule; snapshot?: Snapshot}) {
  const last = state.recent.at(-1)
  return <>
    <div className="mind-row">
      <strong>愉悦度 {number(state.mood.valence)}</strong>
      <strong>唤醒度 {number(state.mood.arousal)}</strong>
      {last && <span>最近刺激 · {events[last.kind]}{last.subject && '（涉及伙伴）'}</span>}
    </div>
    <div className="mind-grid">
      {emotionKeys.map(key => <div className="mind-reading" key={key}>
        <span>{emotions[key]} {number(state.emotion[key])}{state.active.includes(key) && ' · 活跃'}</span>
        <meter min={0} max={100} value={state.emotion[key]} aria-label={emotions[key]}/>
        <small>{config.response?.[key]?.halfLifeMs ? '半衰期 ' + config.response[key]!.halfLifeMs! / 1000 + ' 秒' : '使用内核默认半衰期'}</small>
        {state.origins.map((origin,i) => origin.effects[key]!==undefined &&
          <small key={i}>来源 #{origin.key} · 剩余 {number(origin.effects[key]!)}</small>)}
      </div>)}
    </div>
    {snapshot && <details>
      <summary>性格来源与实际值</summary>
      {traitKeys.map(key => {
        const base = config.traits?.[key] ?? 50
        const local = snapshot.local.traits?.[key]
        return <p key={key}>{traits[key]} · 基线 {base} · 本只 {local ?? '继承'} ·
          {snapshot.local.locked?.includes(key) ? ' 已锁定' : snapshot.local.growth!=='enabled' ? ' 成长未启用'
            : snapshot.development ? ' 有效偏移 ' + number(snapshot.development.offsets[key] ?? 0) : ' 成长记录不可用'}
          {' → '}{number(state.traits[key])}</p>
      })}
    </details>}
    {!Object.keys(state.needs).length ? <p>需求未启用</p> : <details>
      <summary>需求缺口 · 0 已满足，100 急需</summary>
      {needKeys.map(key => {
        const value = state.needs[key]
        if (value === undefined) return null
        const timing = state.needReadings?.[key]
        return <p key={key}>{needs[key]} {number(value)}{state.urgent.includes(key) && ' · 急需'}
          {timing && <>
            {' · '}{activities[timing.activity]} {timing.perMinute > 0 ? '+' : ''}{number(timing.perMinute)} 点/分钟
            {' · '}{timing.edge === 'enter' ? '进入急需' : '退出急需'}门槛 {number(timing.threshold)}
            {' · '}{estimate(timing.etaMs)}
            {timing.blocked && (timing.blocked === 'cooldown' ? ' · 恢复冷却中' : ' · 今日恢复次数已用完')}
          </>}</p>
      })}
    </details>}
  </>
}

export function Result({value}: {value: TrialResult}) {
  const {decision, trace, kind} = value
  return <article>
    <strong>{events[kind]} · {decision && reason(decision.reason)} {decision?.chosen?.intentId}</strong>
    <p>{trace.traceId} · 状态 {trace.before} → {trace.after} · {reason(trace.reason)}</p>
    {trace.rules.map(row => <p key={row.id}>{row.id} · {reason(row.result)}</p>)}
    {trace.effects.map((row, index) => <p key={index}>{row.id} · {row.field} 增量 {number(row.delta)}
      {row.factors.map((item, i) => <span key={i}> · {item.field} {item.input == null ? '未知' : number(item.input)}
        {' × '}{number(item.factor)}</span>)}</p>)}
    {trace.changes.map((row,i) => <p key={i}>{emotions[row.key]} {number(row.before)} → {number(row.after)}
      {' · '}来源 #{row.source} · 请求 {number(row.requested)} · 生效 {number(row.applied)} · 剩余 {number(row.remaining)}
      {' · '}合计 {number(row.raw)} · 裁剪 {number(row.clipped)}{row.limited && ' · ' + reason(row.limited)}</p>)}
    {decision && <>
    <p>行动 {percent(decision.chance)} · 安静 {percent(decision.quiet)} · 温度 {number(decision.temperature)}
      {decision.draw != null && ' · 抽签 #' + (decision.randomIndex + 1) + ' ' + number(decision.draw)}</p>
    {decision.candidates.map((row, index) => <div key={index} className="mind-option">
      <b>{row.intentId} · {row.variant.sourceId}/{row.variant.actionId}
        {row.target.actionId !== row.variant.actionId && ' → ' + row.target.actionId}</b>
      <p>基础 {row.baseWeight} × 偏好 {row.preference} · 效用 {number(row.utility)} · 表现权重 {row.variant.weight}</p>
      {row.contributions.map((term, n) => <p key={n}>{term.field} · {number(term.score)}</p>)}
      <p>行动中占 {percent(row.conditional)} · 每次机会 {percent(row.probability)}</p>
    </div>)}
    {decision.excluded.map((item,i) => <p key={i}>{item.intentId} {item.variant?.actionId} · {reason(item.reason)}
      {item.remainingMs != null && ' · 还需 ' + item.remainingMs + ' ms'}</p>)}
    </>}
  </article>
}
