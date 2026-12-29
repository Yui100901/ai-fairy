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
const serviceLimit = 32 // Chat::validate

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
  const primary = services.find(s => s.serviceId === defaultServiceId)
  return <section className="model-settings" aria-label="模型服务管理">
    {preview && <p>浏览器仅模拟本页绑定，地址固定，不接收密钥，不连接服务。</p>}
    {readOnly && <p className="model-warning">当前模型配置只读，无法更改服务。</p>}
    {stale && !busy && <p role="alert">模型服务已变更。<button type="button" onClick={() => page()}>重新加载</button></p>}
    <fieldset disabled={busy || readOnly || !!stale}>
      {editing && service ? <>
        <div className="model-actions"><button type="button" onClick={() => page()}>取消编辑</button></div>
        {editing.type === 'edit' ?
          <ServiceForm settings={settings} initial={service} ready={credentials[service.serviceId]} lock={lock} saved={saved} />
          : <>
            <strong>删除 {serviceLabel(service, services)}</strong>
            <p>会清除该服务的密钥。{used && '服务仍被引用，请选择替代服务，或取消删除后先停用。'}</p>
            {used && <label>替代模型服务<select value={replacement} onChange={e => choose(e.target.value)}>
              <option value="">请选择其他服务</option>
              {services.filter(s => s.enabled && s.serviceId !== service.serviceId).map(s =>
                <option key={s.serviceId} value={s.serviceId}>{serviceLabel(s, services)} · {s.defaultModel}</option>)}
            </select></label>}
            <Commit settings={settings} label="删除服务" disabled={used && !replacement} lock={lock} saved={saved}
              edit={{ type: 'delete', serviceId: service.serviceId, serviceRevision: service.revision,
                replacement: replacement || undefined, confirmed: true }} />
          </>}
      </> : <>
        <div className="service-toolbar">
          <button className="model-primary" type="button" disabled={services.length >= serviceLimit}
            onClick={() => page({ type: 'edit', service: create(preview), revision })}>
            {preview ? '新增模拟服务' : '新增模型服务'}
          </button>
          <span>{services.length} / {serviceLimit} 个服务</span>
        </div>
        <p>可以添加多个 OpenAI 兼容服务。在「{settings.solo ? '选择聊天模型' : '我的精灵 → 设置 → 模型'}」中跟随默认或单独指定，首次发送前需授权。</p>
        {!defaultServiceId ? <p>尚未选择默认模型服务。</p> : !primary?.enabled &&
          <p className="model-warning">默认服务{primary ? '已停用' : '不存在'}，请重新选择。跟随默认的精灵暂时无法直连。</p>}
        <div className="service-list">{services.map(s => {
          const current = defaultServiceId === s.serviceId
          const people = users(snapshot, s.serviceId)
          const names = (mode: 'inherit' | 'direct') => people.filter(p => p.chat?.mode === mode)
            .map(p => petLabel(p, snapshot.pets)).join('、')
          const followers = names('inherit')
          const assigned = names('direct')
          const label = serviceLabel(s, services)
          return <div key={s.serviceId} role="group" className="service-card" aria-label={label}>
            <div className="service-title">
              <strong>{label}</strong>
              <span className="service-badge" data-tone={s.enabled ? 'active' : undefined}>{s.enabled ? '已启用' : '已停用'}</span>
              {current && <span className="service-badge" data-tone="default">默认服务</span>}
            </div>
            <div>
              <p>默认模型 · <bdi>{s.defaultModel}</bdi></p>
              <p><bdi>{endpoint(s.baseUrl)}</bdi></p>
              <p>{s.auth === 'bearer' && 'Bearer · '}{keyState(s, credentials[s.serviceId])}</p>
              {followers && <p>跟随默认 · {followers}</p>}
              {assigned && <p>单独指定 · {assigned}</p>}
              {!people.length && <p>暂无精灵使用</p>}
            </div>
            <div className="service-actions">
              <button type="button" onClick={() => page({ type: 'edit', service: s, revision })}>编辑</button>
              <button type="button" onClick={() => page({ type: 'delete', service: s, revision })}>删除</button>
              {(current || s.enabled) && <Commit settings={settings} label={current ? '取消默认' : '设为默认'}
                lock={lock} saved={saved} edit={{ type: 'default', serviceId: current ? null : s.serviceId, confirmed: true }} />}
            </div>
          </div>
        })}</div>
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
