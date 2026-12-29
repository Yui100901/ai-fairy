import { useEffect, useState } from 'react'
import { petLabel } from '../../../profiles/model'
import { defaultChat, type ChatService } from '../binding'
import { Commit } from './Commit'
import { keyState, ServiceForm } from './ServiceForm'
import { endpoint, serviceLabel, users, type ModelSettings } from './model'
import './settings.css'

function create(preview: boolean): ChatService {
  return {
    revision: 0, targetRevision: 0, protocol: 'openai', enabled: true,
    serviceId: preview ? 'demo-' + crypto.getRandomValues(new Uint32Array(1))[0] : '',
    name: preview ? '本页演示' : '', defaultModel: preview ? 'demo' : '',
    baseUrl: preview ? 'http://localhost/demo' : '', auth: preview ? 'none' : 'bearer',
  }
}

type Page = { type: 'edit' | 'delete'; service: ChatService; revision: number }

function Manager({ settings }: { settings: ModelSettings }) {
  const { snapshot, status, preview, readOnly } = settings
  const { services, defaultServiceId, revision } = snapshot.chat ?? defaultChat()
  const [editing, edit] = useState<Page>()
  const [replacement, choose] = useState('')
  const [busy, lock] = useState(false)
  const [credentials, setCredentials] = useState<Record<string, boolean>>({})
  const [notice, notify] = useState('')
  useEffect(() => {
    let active = true
    if (status) void status().then(result => { if (active) setCredentials(result.credentials) })
      .catch(() => { if (active) setCredentials({}) })
    return () => { active = false }
  }, [status, revision])

  function page(next?: Page) {
    edit(next)
    choose('')
    notify('')
  }
  function saved() {
    page()
    notify('模型服务设置已保存。')
  }
  const stale = editing && editing.revision !== revision
  const service = editing?.service
  const used = service && (users(snapshot, service.serviceId).length > 0 || service.serviceId === defaultServiceId)
  return <section className="model-settings" aria-label="模型服务管理">
    <p>{preview ? '浏览器仅模拟本页绑定，地址固定，不接收密钥，不连接服务。'
      : '小屋统一管理服务。在每只精灵的「设置 → 聊天模型」选择使用方式，首次发送前单独授权。'}</p>
    {stale && !busy && <p role="alert">模型服务已变更。<button type="button" onClick={() => page()}>重新加载</button></p>}
    <fieldset disabled={busy || readOnly || !!stale}>
      {editing && service ? <>
        <div className="model-actions"><button type="button" onClick={() => page()}>取消编辑</button></div>
        {editing.type === 'edit' ?
          <ServiceForm settings={settings} initial={service} ready={credentials[service.serviceId]} lock={lock} saved={saved} />
          : <>
            <strong>删除 {serviceLabel(service)}</strong>
            <p>会清除该服务的密钥。{used && '服务仍被引用，请选择替代服务，或取消删除后先停用。'}</p>
            {used && <label>替代模型服务<select value={replacement} onChange={e => choose(e.target.value)}>
              <option value="">请选择其他服务</option>
              {services.filter(s => s.enabled && s.serviceId !== service.serviceId).map(s =>
                <option key={s.serviceId} value={s.serviceId}>{serviceLabel(s)}</option>)}
            </select></label>}
            <Commit settings={settings} label="删除服务" disabled={used && !replacement} lock={lock} saved={saved}
              edit={{ type: 'delete', serviceId: service.serviceId, serviceRevision: service.revision,
                replacement: replacement || undefined, confirmed: true }} />
          </>}
      </> : <>
        <button className="model-primary" type="button" onClick={() => page({ type: 'edit', service: create(preview), revision })}>
          {preview ? '新增模拟服务' : '新增模型服务'}
        </button>
        {!defaultServiceId && <p>尚未选择默认模型服务。</p>}
        {services.map(s => {
          const current = defaultServiceId === s.serviceId
          const people = users(snapshot, s.serviceId)
          return <section key={s.serviceId} role="group" className="model-item" aria-label={serviceLabel(s)}>
            <strong>{serviceLabel(s)}{current && ' · 默认服务'}</strong>
            <p>{s.defaultModel} · {s.enabled ? '已启用' : '已停用'} · {s.auth === 'bearer' && 'Bearer · '}{keyState(s, credentials[s.serviceId])}</p>
            <p><bdi>{endpoint(s.baseUrl)}</bdi></p>
            <p>{people.length ? '使用中 · ' + people.map(p => petLabel(p, snapshot.pets)).join('、') : '暂无精灵使用'}</p>
            <div className="model-actions">
              <button type="button" onClick={() => page({ type: 'edit', service: s, revision })}>编辑</button>
              <button type="button" onClick={() => page({ type: 'delete', service: s, revision })}>删除</button>
              {(current || s.enabled) && <Commit settings={settings} label={current ? '取消默认' : '设为默认'}
                lock={lock} saved={saved} edit={{ type: 'default', serviceId: current ? null : s.serviceId, confirmed: true }} />}
            </div>
          </section>
        })}
      </>}
    </fieldset>
    {notice && <p role="status">{notice}</p>}
  </section>
}

export function ChatSettings({ settings, defaultOpen = false }: { settings: ModelSettings; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return <details className="voice-components" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>模型服务</summary>
    {open && <Manager settings={settings} />}
  </details>
}
