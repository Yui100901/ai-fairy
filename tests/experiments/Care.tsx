import { useState } from 'react'
import { advance, block, configure, day, disable, hour, names, owners, pause, restart, start, stops, trigger,
  type Event, type Owner, type Policy, type Stop } from './careModel'

function pad(n: number) { return String(n).padStart(2, '0') }
const hours = Array.from({ length: 24 }, (_, i) => i)

function NumberChoice({ label, value, values, set, unit }: {
  label: string; value: number; values: number[]; set: (n: number) => void; unit: string
}) {
  return <label>{label}
    <select value={value} onChange={e => set(Number(e.target.value))}>
      {values.map(n => <option key={n} value={n}>{n}{unit}</option>)}
    </select>
  </label>
}

export function Care() {
  const [s, set] = useState(start)
  const act = (...events: Event[]) => set(trigger(s, events))
  const change = (pet: Owner, policy: Partial<Policy>) => set(configure(s, pet, policy))
  return <section aria-label="主动关心评估">
    <h2>主动关心</h2>
    <p>只模拟本地动作和文字。模型与联网朗读均未接入。时钟由下方按钮推进。</p>
    <h3>第 {day(s.now) + 1} 天 · {pad(hour(s.now))}:{pad(Math.floor(s.now / 60) % 60)}:{pad(s.now % 60)}</h3>
    <div className="actions">
      {([['5 秒', 5], ['1 分钟', 60], ['30 分钟', 1800], ['1 小时', 3600], ['1 天', 86400]] as const).map(([label, seconds]) =>
        <button type="button" key={label} onClick={() => set(advance(s, seconds))}>＋{label}</button>)}
      <button type="button" onClick={() => set(restart(s))}>模拟重启</button>
    </div>
    <div className="actions">
      <button type="button" onClick={() => set(pause(s))}>{s.paused ? '恢复关心' : '暂停关心'}</button>
      <button type="button" onClick={() => set(disable(s))}>一键关闭关心</button>
    </div>
    <output aria-live="polite">{s.active
      ? names[s.active.pet] + s.active.pose + ' · ' + s.active.line
      : '安静待机'}</output>
    <p>{s.reason}</p>
    <fieldset>
      <legend>模拟环境 · 任一勾选都会暂停打扰</legend>
      <div className="actions">
        {(Object.keys(stops) as Stop[]).map(k => <label key={k}>
          <input type="checkbox" checked={s.blocked.includes(k)} onChange={() => set(block(s, k))} />{stops[k]}
        </label>)}
      </div>
    </fieldset>
    {owners.map(pet => {
      const { policy: p, count } = s.pets[pet]
      return <fieldset key={pet}>
        <legend>{names[pet]} · 今日 {count} / {p.limit} 次</legend>
        <div className="actions">
          <label><input type="checkbox" checked={p.enabled} onChange={e => change(pet, { enabled: e.target.checked })} />开启{names[pet]}</label>
          <label><input type="checkbox" checked={p.finished} onChange={e => change(pet, { finished: e.target.checked })} />专注结束提醒</label>
          <label><input type="checkbox" checked={p.head} onChange={e => change(pet, { head: e.target.checked })} />摸头回应</label>
        </div>
        <div className="actions">
          <NumberChoice label="冷却" value={p.cooldown} values={[5, 15, 30, 60, 120]} set={cooldown => change(pet, { cooldown })} unit=" 分钟" />
          <NumberChoice label="每日上限" value={p.limit} values={[1, 2, 3, 4, 5]} set={limit => change(pet, { limit })} unit=" 次" />
          <NumberChoice label="安静开始" value={p.from} values={hours} set={from => change(pet, { from })} unit=" 时" />
          <NumberChoice label="安静结束" value={p.until} values={hours} set={until => change(pet, { until })} unit=" 时" />
        </div>
        <div className="actions">
          <button type="button" onClick={() => act({ pet, kind: 'finished' })}>{names[pet]} · 专注结束</button>
          <button type="button" onClick={() => act({ pet, kind: 'head' })}>摸摸{names[pet]}</button>
        </div>
      </fieldset>
    })}
    <p>安静起止相同表示全天可触发。两只共用 1 分钟间隔，两次休息提醒至少相隔 10 分钟。同时触发优先回应摸头。错过的事件不补发。</p>
    <div className="actions">
      <button type="button" onClick={() => act({ pet: 'white', kind: 'finished' }, { pet: 'star', kind: 'head' })}>同时触发两只</button>
      <button type="button" onClick={() => act({ pet: 'white', kind: 'head' }, { pet: 'white', kind: 'head', copy: true })}>小白和一个副本</button>
    </div>
  </section>
}
