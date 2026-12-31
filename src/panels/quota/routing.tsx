import type { PetId } from '../../preview/model'
import { appNames, type Profile } from '../../profiles/model'
import { sourceNames, type SourceId } from '../../quota/api'
import type { Edit, RulesView } from '../../reminders/client'
import type { Rules } from '../../reminders/rules'

export interface Routing extends Pick<RulesView, 'candidates' | 'active' | 'order'> {
  pref: Rules
  source(pet: Profile): SourceId | undefined
  edit(value: Edit): void
  select(id: PetId, value: string): void
  toggle(source: SourceId): void
  retry(): void
}

function known(value: string): value is SourceId { return Object.hasOwn(sourceNames, value) }

export function PetQuotaSource({ routing, pet, value, change, label }: {
  routing: Routing; pet: Profile; value: string; label?: string; change: (value: string) => void
}) {
  const options = routing.candidates.filter(id => id !== 'dsh')
  return <label>额度来源
    <select aria-label={label ?? pet.name + '的额度来源'} value={value} onChange={e => change(e.target.value)}>
      <option value="">跟随聊天绑定 · {appNames[pet.runtime]}</option>
      {known(value) && value !== 'dsh' && !options.includes(value) &&
        <option value={value}>{sourceNames[value]}（等待可用）</option>}
      {options.map(id => <option key={id} value={id}>
        {sourceNames[id]}{routing.pref.disabled.includes(id) && '（全局已停用）'}
      </option>)}
      <option value="off">隐藏</option>
    </select>
  </label>
}

export function QuotaSettings({ routing }: { routing: Routing }) {
  const { candidates, pref } = routing
  return <details className="balance-settings">
    <summary>全局额度来源</summary>
    <p>停用来源会停止该来源的自动查询，影响所有共用它的精灵。单只隐藏仅移除该精灵的读数和提醒。</p>
    <div className="balance-choices">
      {candidates.map(id => <label key={id}><input type="checkbox"
        checked={!pref.disabled.includes(id)} onChange={() => routing.toggle(id)}/>{sourceNames[id]}</label>)}
      <button onClick={routing.retry}>重新检测额度</button>
    </div>
    <p>登录官方工具或配置来源后可重新检测。Claude Code 需要配置状态行，千问使用百炼 CLI，智谱和 Z.ai 需要各自的 Coding Plan 密钥。</p>
  </details>
}
