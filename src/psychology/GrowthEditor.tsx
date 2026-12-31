import { useState } from 'react'
import { traitKeys, type Local, type Trait } from './config'
import { traitNames } from './presets'
import { resetDevelopment, type Snapshot, type GrowthView } from './repository'
import { resolvePsychology } from './resolve'
import type { DevelopmentRule } from './engine/options'

const cooperation: DevelopmentRule = {
  id: 'cooperation', on: 'social.cooperation.completed', trait: 'extraversion',
  minSessions: 5, minDays: 3, minPartners: 2, step: 1, limit: 15, halfLifeMs: 10 * 86400000,
}
type Scope = Trait | 'habits' | 'offsets'
export function GrowthEditor({petId,snapshot,change,onReset,busy,report}: {
  petId: string
  snapshot: Snapshot
  change: (draft: Snapshot) => void
  onReset: (view: GrowthView) => void
  busy: (working: boolean) => void
  report: (message: string) => void
}) {
  const [pending, confirm] = useState<Scope>()
  const {module, local, development} = snapshot
  const effective = resolvePsychology({...snapshot, enabled: true})
  if (!module || !effective) return null
  const rules = module.development ?? []
  const mode = local.growth ?? 'off'
  function select(growth: Local['growth']) {
    if (!module) return
    const selected = growth !== 'off' && !module.development ? {...module, development: [cooperation]} : module
    change({...snapshot, local: {...local, growth}, module:selected})
  }
  async function reset(scope: Scope) {
    busy(true)
    try {
      const updated = await resetDevelopment(petId, snapshot, scope)
      onReset(updated)
      report('已更新本只成长记录。性格模板和伙伴关系不变。')
    } catch(error) { report(String(error)) }
    finally { busy(false); confirm(undefined) }
  }
  return <details className="mind-editor">
    <summary>习惯与性格成长 · {mode === 'off' ? '已关闭' : mode === 'habits' ? '仅习惯' : '允许成长'}</summary>
    <p>仅本机已确认的合作会积累经历。关闭时暂停记录和应用，不补算。锁定的维度不变化。</p>
    {!development && <p>需要在桌面版开启「在本机记住共同经历」，才能读取和积累成长记录。</p>}
    <div className="mind-row">
      <label>养成模式<select value={mode} onChange={e => select(e.target.value as Local['growth'])}>
        <option value="off">关闭</option>
        <option value="habits">仅形成伙伴习惯</option>
        <option value="enabled">允许有限性格成长</option>
      </select></label>
      {development && <span>本机习惯 {development.habitCount} 条</span>}
    </div>
    {!rules.length && <button type="button" onClick={() => change({...snapshot, module:{...module, development:[cooperation]}})}>加入合作成长示例</button>}
    {rules.map(rule => <p key={rule.id}>{rule.id} · {traitNames[rule.trait as Trait]} · 至少 {rule.minDays} 日、
      {rule.minPartners} 位伙伴、{rule.minSessions} 次独立合作 · 每日变化 {rule.step} · 上限 ±{rule.limit}</p>)}
    {traitKeys.map(k => <div key={k} className="mind-row">
      <b>{traitNames[k]}</b>
      <span>基线 {module.traits?.[k] ?? 50} · 本只 {local.traits?.[k] ?? '继承'} · 偏移 {development ? development.offsets[k] ?? 0 : '不可用'}
        {local.locked?.includes(k) && '（锁定）'} → {effective.module.traits[k]}</span>
      {development?.lastStep[k] && <span>最近合作成长日 {development.lastStep[k]}</span>}
      {development?.offsets[k] !== undefined && <button type="button" onClick={() => confirm(k)}>重置{traitNames[k]}成长</button>}
    </div>)}
    {development && <div className="mind-row">
      <button type="button" disabled={!development.habitCount} onClick={() => confirm('habits')}>仅清空习惯</button>
      <button type="button" disabled={!Object.keys(development.offsets).length} onClick={() => confirm('offsets')}>重置全部成长偏移</button>
    </div>}
    {pending && <div className="mind-row">
      <span>将立即清除{pending === 'habits' ? '本只所有习惯和待累计经历' : pending === 'offsets' ? '所有性格偏移' : traitNames[pending] + '偏移'}，无法撤销。</span>
      <button type="button" onClick={() => void reset(pending)}>确认重置记录</button>
      <button type="button" onClick={() => confirm(undefined)}>取消重置</button>
    </div>}
  </details>
}
