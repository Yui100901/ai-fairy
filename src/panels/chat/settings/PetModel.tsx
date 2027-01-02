import { useEffect, useState } from 'react'
import { appNames, type Profile } from '../../../profiles/model'
import { defaultBinding, defaultChat, resolveChat } from '../binding'
import { choiceOf, endpoint, serviceLabel, validateParams, type Choice, type ModelSettings } from './model'
import { Commit } from './Commit'

export function PetModel({ settings, pet, grouped, lock, saved, onDirty }: {
  settings: ModelSettings
  pet: Profile
  grouped?: boolean
  lock: (busy: boolean) => void
  saved: (pet: Profile) => void
  onDirty?: (dirty: boolean) => void
}) {
  const config = settings.snapshot.chat ?? defaultChat()
  const original = pet.chat ?? defaultBinding()
  const [draft, setDraft] = useState(() => choiceOf(original))
  const [notice, setNotice] = useState('')
  const direct = draft.mode === 'inherit' || draft.mode === 'direct'
  const target = resolveChat(config, { ...pet, chat: { ...original, ...draft } })
  const service = target.kind === 'direct' ? config.services.find(s => s.serviceId === target.serviceId) : undefined
  const selection = target.kind === 'off' ? '已关闭' : target.kind === 'official'
    ? '官方 · ' + appNames[target.runtime]
    : (target.serviceSource === 'global' ? '跟随默认' : '单独指定') + ' · ' +
      (service ? serviceLabel(service, config.services) + (service.enabled ? '' : '（已停用）')
        : target.serviceId ? '服务已失效' : '未选择服务')
  const problem = validateParams(draft)
  const dirty = JSON.stringify(choiceOf(original)) !== JSON.stringify(draft)
  useEffect(() => { onDirty?.(dirty) }, [onDirty, dirty])
  function change(patch: Partial<Choice>) {
    setDraft({ ...draft, ...patch })
    setNotice('')
  }
  return <section className="model-settings" onKeyDown={e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault()
  }}>
    <div className="scope-heading">
      <h3>聊天模型 · {pet.name}<span className="service-selection">{selection}{dirty && ' · 未保存'}</span></h3>
      <span className="save-scope-badge">独立保存</span>
    </div>
    <p>单独保存聊天配置。跟随软件、查额和朗读设置保持不变。</p>
    {!settings.solo && pet.runtime === 'unbound' && <p>可直接选择模型服务。需要官方聊天时，请先在上方选择对话程序并用底部「保存」确认。</p>}
    {pet.runtime === 'dsh' && !pet.dshEnabled && <p>请先在上方启用 DSH 并保存。直连服务仍可独立使用。</p>}
    {grouped && <p>临时副本共用原件的聊天、记忆和授权。</p>}
    {settings.preview && <p>浏览器仅模拟绑定，不能连接模型。</p>}
    <div className="model-grid">
      <label>聊天方式
        <select value={draft.mode} onChange={e => {
          const mode = e.target.value as Choice['mode']
          change({ ...choiceOf(defaultBinding()), mode })
        }}>
          {!settings.solo && <option value="official" disabled={pet.runtime === 'unbound' || (pet.runtime === 'dsh' && !pet.dshEnabled)}>官方运行时 · {appNames[pet.runtime]}</option>}
          <option value="inherit">跟随默认直连</option>
          <option value="direct">指定直连服务</option>
          <option value="off">关闭聊天</option>
        </select>
      </label>
      {draft.mode === 'direct' && <label>指定模型服务
        <select value={draft.serviceId ?? ''} onChange={event => change({ serviceId: event.target.value || null })}>
          <option value="">请选择服务</option>
          {draft.serviceId && !service && <option value={draft.serviceId} disabled>原服务不可用，请重新选择</option>}
          {config.services.map(s => <option value={s.serviceId} key={s.serviceId} disabled={!s.enabled}>
            {serviceLabel(s, config.services)} · {s.defaultModel}{config.defaultServiceId === s.serviceId && '（默认）'}{!s.enabled && '（已停用）'}</option>)}
        </select>
      </label>}
    </div>
    {target.kind === 'direct' && <>
      {target.error && <p className="model-warning">{target.error}。可在「{settings.solo ? '模型服务' : '对话设置 → 语言模型 → 模型服务'}」中管理。</p>}
      {service && <>
        <div className="model-review">
          <strong>实际模型 · <bdi>{target.model}</bdi></strong>
          <p><bdi>{endpoint(service.baseUrl)}</bdi></p>
        </div>
        <label>模型覆盖<input maxLength={160} value={draft.model ?? ''} placeholder={service.defaultModel}
          onChange={e => change({ model: e.target.value || null })} /></label>
        <div className="model-actions">
          <span>{target.model} · {target.modelSource === 'pet' ? '本只' : '服务默认'}</span>
          <button type="button" disabled={draft.model == null} onClick={() => change({ model: null })}>恢复继承模型</button>
        </div>
        <div className="model-grid">{(['maxTokens', 'temperature'] as const).map(key => {
          const tokens = key === 'maxTokens'
          const label = tokens ? '回复上限' : '温度'
          if (service[key] == null) return <p key={key}>{label} · 服务未开放，不发送此参数。</p>
          return <div key={key}>
            <label>{label}<input type="number" min={tokens ? 1 : 0} max={tokens ? 8192 : 2} step={tokens ? 1 : 'any'}
              placeholder={String(service[key])} value={draft[key] ?? ''}
              onChange={e => change({ [key]: e.target.value === '' ? null : e.target.valueAsNumber })} /></label>
            <div className="model-actions">
              <span>{target[key]} · {draft[key] == null ? '服务默认' : '本只'}</span>
              <button type="button" disabled={draft[key] == null} onClick={() => change({ [key]: null })}>恢复继承{label}</button>
            </div>
          </div>
        })}</div>
      </>}
    </>}
    {problem && <p role="alert">{problem}</p>}
    {dirty && <>
      <p>请先保存模型绑定，关闭设置会放弃未保存的更改。</p>
      <button type="button" onClick={() => setDraft(choiceOf(original))}>放弃模型修改</button>
    </>}
    <Commit settings={settings} lock={lock} disabled={!dirty || !!problem || (direct && !service?.enabled)}
      edit={{ type: 'bind', petId: pet.id, petRevision: pet.revision, choice: draft, confirmed: true }}
      saved={result => {
        const updated = result.pets.find(p => p.id === pet.id)!
        saved(updated)
        setDraft(choiceOf(updated.chat ?? defaultBinding()))
        setNotice('聊天模型已保存。')
      }} label="保存模型绑定" />
    {notice && <p role="status">{notice}</p>}
  </section>
}
