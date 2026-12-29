import { useEffect, useRef, useState } from 'react'
import { petLabel, type Profile } from '../../profiles/model'
import type { Speech } from '../speech'
import { initialService, resolveSpeech, type Change, type Service, type TtsApi, type TtsConfig } from '../tts'
import { Audition, Destination } from './Audition'
import { ServiceEditor, kinds } from './ServiceEditor'
import { Parameters, serviceLabel } from './Parameters'
import { ServiceChoice } from './PetSpeech'
import './settings.css'

interface Props {
  config: TtsConfig
  pets: Profile[]
  api?: TtsApi
  speech: Speech
  save: (config: TtsConfig, change?: Change) => Promise<void>
  readOnly: boolean
}

type Edit = { page: 'service' | 'delete'; service: Service } | { page: 'global'; service?: Service }
type Save = (config: TtsConfig, change?: Change) => void

function impact(config: TtsConfig, pets: Profile[], serviceId: string) {
  const shared = config.global.serviceId === serviceId
  const users = pets.filter(p => p.tts?.serviceId ? p.tts.serviceId === serviceId : shared && followsGlobal(p))
  return [shared ? '全局默认' : '', ...users.map(p => petLabel(p, pets) + (p.tts?.disabled || !p.enabled ? '（已关闭）' : ''))]
    .filter(Boolean).join('、')
}

function followsGlobal(pet: Profile) {
  return pet.enabled && !pet.tts?.disabled && !pet.tts?.serviceId
}

function GlobalEditor({ config, previewService, pets, speech, network, save, cancel }: {
  config: TtsConfig
  previewService?: Service
  pets: Profile[]
  speech: Speech
  network: boolean
  save: Save
  cancel: () => void
}) {
  const [global, change] = useState({ ...config.global, serviceId: previewService?.serviceId ?? config.global.serviceId })
  const next = { ...config, global }
  const resolved = resolveSpeech(next)
  const follows = pets.filter(followsGlobal)
  const switching = global.serviceId !== config.global.serviceId
  return <>
    <div className="tts-row"><strong>全局朗读</strong><button type="button" onClick={cancel}>取消编辑</button></div>
    <ServiceChoice services={config.services} label="默认语音服务" value={global.serviceId ?? ''}
      change={serviceId => change({ ...global, serviceId })} />
    <p>跟随全局服务 · {follows.map(p => petLabel(p, pets)).join('、') || '暂无'}</p>
    {switching && follows.map(pet => {
      const result = resolveSpeech(next, pet)
      const notes = [...result.warnings, result.error].filter(Boolean)
      return notes.length ? <p className="tts-warning" key={pet.id}>{petLabel(pet, pets)} · {notes.join('。')}</p> : null
    })}
    {resolved.service && resolved.service.kind !== 'system' && <>
      <Destination service={resolved.service} />
      <p>手动朗读时会发送所选回复及合成参数，服务可能收费。</p>
    </>}
    <button type="button" onClick={() => change({ serviceId: global.serviceId })}>恢复服务默认参数</button>
    <Parameters level="global" value={global} resolved={resolved} change={prefs => change({ ...prefs, serviceId: global.serviceId })} />
    <Audition config={next} speech={speech} network={network} />
    <div className="tts-row">
      <button type="button" className="tts-primary" disabled={!resolved.service?.enabled}
        onClick={() => save(next)}>{switching ? '确认切换默认服务' : '保存全局设置'}</button>
      <button type="button" onClick={cancel}>取消</button>
    </div>
  </>
}

function DeleteService({ service, config, users, save, cancel }: {
  service: Service
  config: TtsConfig
  users: string
  save: Save
  cancel: () => void
}) {
  const [replacement, choose] = useState('')
  const services = config.services.filter(s => s.serviceId !== service.serviceId)
  const target = services.find(s => s.serviceId === replacement && s.enabled)
  const global = service.serviceId === config.global.serviceId ? { ...config.global, serviceId: replacement } : config.global
  return <>
    <strong>删除“{serviceLabel(service)}”</strong>
    <p>删除后将停止相关朗读并清除该服务的凭据。文字聊天不受影响。</p>
    {users && <>
      <p className="tts-warning">正在使用 · {users}。请先解除引用或选择替代服务，专属音色和风格需要重新核对。</p>
      <ServiceChoice services={services} label="替代服务" value={replacement} change={choose} />
      {target && target.kind !== 'system' && <>
        <Destination service={target} />
        <p>手动朗读时所选回复和合成参数将发往新服务，可能产生费用。</p>
      </>}
    </>}
    <div className="tts-row">
      <button type="button" disabled={!!users && !target} onClick={() => save({ ...config, services, global },
        { serviceId: service.serviceId, replacement: target?.serviceId })}>确认删除</button>
      <button type="button" onClick={cancel}>取消删除</button>
    </div>
  </>
}

function Manager({ config, pets, api, speech, save, readOnly }: Props) {
  const [editing, setEditing] = useState<(Edit & { base: TtsConfig })>()
  const [ready, setReady] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(false)
  const stale = editing && config.revision !== editing.base.revision

  useEffect(() => {
    let active = true
    if (api) void api.status().then(value => { if (active) setReady(value) }).catch(() => { if (active) setReady({}) })
    return () => { active = false }
  }, [api, config.revision])

  function edit(action?: Edit) {
    setError('')
    setNotice('')
    setEditing(action && { ...action, base: config })
  }

  async function commit(next: TtsConfig, change?: Change) {
    if (pending.current || stale || readOnly) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await save(next, change)
      edit()
      setNotice('语音设置已保存。')
    } catch (reason) {
      setError(typeof reason === 'string' && /[\u4e00-\u9fff]/.test(reason) ? reason :
        '语音设置未保存，请检查配置并重试。')
    } finally {
      setBusy(false)
      pending.current = false
    }
  }
  const cancel = () => edit()
  return <section className="tts" aria-label="语音服务管理">
    {!api && <p>浏览器预览仅本页生效，可试用系统语音。网络服务和凭据管理仅在桌面版提供。</p>}
    {readOnly && <p className="tts-warning">{api ? '语音配置只读，请先恢复设置或使用支持当前配置的版本。' : '当前为只读预览。'}</p>}
    {!api && readOnly && <Audition config={config} speech={speech} network={false} />}
    {stale && !busy && <p role="alert">语音配置已更新，请取消编辑后重试。
      <button type="button" onClick={cancel}>重新加载</button></p>}
    <fieldset disabled={busy || readOnly || !!stale}>
      {!editing ? <>
        <div className="tts-row">
          <button type="button" className="tts-primary" onClick={() => edit({ page: 'global' })}>全局朗读</button>
          {api && (['openai', 'http'] as const).map(kind => <button type="button" key={kind}
            onClick={() => edit({ page: 'service', service: initialService(kind) })}>新增{kinds[kind]}</button>)}
        </div>
        <p>仅在点击朗读或试听时合成。语音服务与对话账号、离线转写相互独立。</p>
        {!config.services.some(s => s.enabled) && <p className="tts-warning">没有启用的服务，可以继续文字聊天。</p>}
        {config.services.map(service => {
          const id = service.serviceId
          const users = impact(config, pets, id)
          const remote = service.kind !== 'system'
          const locked = !api && remote
          return <div key={id} className="tts-service" role="group" aria-label={serviceLabel(service)}>
            <div>
              <strong>{serviceLabel(service)}</strong>
              <p>{kinds[service.kind]} · {service.enabled ? '已启用' : '已停用'}
                {service.model && ' · ' + service.model}
                {remote && (' · ' + (!service.credential ? '免密' : ready[id] === false ? '凭据不可用'
                  : ready[id] ? '凭据已就绪' : '凭据待检查'))}</p>
              <p>{users || '暂无精灵使用'}</p>
            </div>
            <div className="tts-row">
              <button type="button" disabled={locked} onClick={() => edit({ page: 'service', service })}>编辑与试听</button>
              {service.enabled && config.global.serviceId !== id && <button type="button" disabled={locked}
                onClick={() => edit({ page: 'global', service })}>设为默认</button>}
              {remote && <button type="button" disabled={locked} onClick={() => edit({ page: 'delete', service })}>删除</button>}
            </div>
          </div>
        })}
      </> : editing.page === 'global'
        ? <GlobalEditor config={editing.base} previewService={editing.service} pets={pets}
            speech={speech} network={!!api} save={commit} cancel={cancel} />
        : editing.page === 'delete'
          ? <DeleteService config={editing.base} service={editing.service}
              users={impact(editing.base, pets, editing.service.serviceId)} save={commit} cancel={cancel} />
          : <ServiceEditor config={editing.base} initial={editing.service} credentialReady={ready[editing.service.serviceId]}
              impact={impact(editing.base, pets, editing.service.serviceId)} speech={speech} save={commit} cancel={cancel} />}
    </fieldset>
    {busy && <p role="status">正在保存语音设置…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>
}

export function TtsSettings({ defaultOpen = false, ...props }: Props & { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return <details className="voice-components" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>语音服务</summary>
    {open && <Manager {...props} />}
  </details>
}
