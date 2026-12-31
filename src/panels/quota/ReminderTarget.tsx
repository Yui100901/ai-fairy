import { QuotaExpression, type Center } from '../../reminders/Settings'
import { useState } from 'react'
import type { PetId } from '../../preview/model'
import { petLabel, type Profile, type Patch } from '../../profiles/model'
import { sourceNames, type SourceId } from '../../quota/api'
import { fresh, type View } from '../../quota/monitor'
import { PetQuotaSource, type Routing } from './routing'

interface Props {
  center: Center
  pets: Profile[]
  selected?: PetId
  select: (id: PetId) => void
  save: (pet: Profile, patch: Patch) => Promise<void>
  saving: boolean
  routing?: Routing
  views: Partial<Record<SourceId, View>>
}

export function ReminderTarget({ center, pets, selected, select, save, saving, routing, views }: Props) {
  const [failed, setFailed] = useState<PetId>()
  const pet = pets.find(p => p.id === selected) ?? pets[0]
  if (!pet) return null
  const choice = routing?.pref.selected[pet.id]
  const source = choice ?? pet.runtime
  const id = source === 'off' || source === 'unbound' ? undefined : source
  const view = id && views[id]
  const wallet = id === 'dsh'
  const assigned = pets.filter(p => wallet ? routing?.source(p) === 'dsh'
    : (routing?.pref.selected[p.id] ?? p.runtime) === id)
  const disabled = id && routing?.pref.disabled.includes(id)
  const status = source === 'off' ? '本只已隐藏读数' : !id ? '未绑定来源'
    : disabled ? '全局查询已停用'
    : wallet && !pet.dshEnabled ? '本只未启用 DSH'
    : wallet && !pet.dshBalance ? '本只未授权查询钱包余额'
    : routing && !routing.source(pet) ? '来源不可用，请检查登录、授权或重新检测'
    : view?.busy ? '正在查询' : view?.error ? view.error + (view.snapshot ? '，上次读数已过期' : '')
    : fresh(view) ? '读数有效' : view?.snapshot ? '读数已过期，等待刷新'
    : routing ? '等待有效读数' : '请在下方启用查询或检查桌面服务'
  return <div className="reminder-target">
    <div className="balance-choices">
      <label>目标精灵<select aria-label="提醒目标精灵" value={pet.id}
        onChange={e => select(e.target.value)}>
        {pets.map(p => <option value={p.id} key={p.id}>{petLabel(p, pets)}</option>)}
      </select></label>
      {routing && <PetQuotaSource label="提醒显示来源" routing={routing} pet={pet}
        value={choice ?? ''} change={value => routing.select(pet.id, value)} />}
      {!wallet && <label><input type="checkbox" disabled={saving} checked={pet.alerts}
        onChange={e => {
          setFailed(undefined)
          void save(pet, { alerts: e.target.checked }).catch(() => setFailed(pet.id))
        }} />本只额度提醒</label>}
    </div>
    {failed === pet.id && <p role="alert">未能保存本只提醒，请重新核对设置。</p>}
    <p>{id && sourceNames[id] + ' · '}{routing && id && !disabled && '全局已启用 · '}{status}</p>
    {wallet ? <p>钱包仅显示余额，不触发额度提醒。可在本只模型设置中管理授权和手动查询。</p>
      : <p>关闭本只提醒不停止查询。百分比在剩余 20%、10% 和用尽时提醒，次数与金额在下方读数中设置阈值。</p>}
    {wallet && !assigned.length ? <p>当前没有精灵可自动显示钱包余额。</p>
      : id && <p>共用此来源{!wallet && '与当前账号阈值'}的精灵为{assigned.map(p => petLabel(p, pets)).join('、')}。
        {!wallet && '同一读数只由一只已开启提醒的精灵提示。'}</p>}
    <QuotaExpression center={center} pet={pet} />
  </div>
}
