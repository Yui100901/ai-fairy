import { useRef, useState } from 'react'
import { appNames, type Profile } from '../../profiles/model'
import type { ChatTarget } from './api'
import { resolveChat, type ChatConfig } from './binding'
import { chatFailure, endpoint, serviceLabel, type ModelSettings } from './settings/model'

export interface Destination {
  kind: 'official' | 'direct' | 'off'
  target: ChatTarget
  label: string
  url?: string
  error?: string
}

// Use the native effective target for delivery. The client never supplies
// an endpoint, API key or history. An inconsistent snapshot fails closed.
export function destination(pet: Profile, config?: ChatConfig): Destination {
  const resolved = resolveChat(config, pet)
  const native = config?.targets?.[pet.id]
  const target: ChatTarget = {
    petId: pet.id, generation: resolved.generation, runtime: 'unbound', accountRef: null,
  }
  const stale = '配置已更新，请重新核对聊天目标。'
  if (resolved.kind === 'off') return { kind: 'off', target, label: '聊天已关闭', error: resolved.error }
  if (resolved.kind === 'official') {
    return {
      kind: 'official', label: appNames[pet.runtime],
      target: { ...target, runtime: pet.runtime, accountRef: pet.accountRef,
        generation: native ? resolved.generation : pet.generation },
      error: native && (native.kind !== 'official' || native.runtime !== pet.runtime) ? stale : resolved.error,
    }
  }
  const service = config?.services.find(s => s.serviceId === resolved.serviceId)
  const label = service ? serviceLabel(service, config?.services) : '直连不可用'
  if (!service || native?.kind !== 'direct' || native.serviceId !== resolved.serviceId ||
    native.revision !== resolved.serviceRevision || native.model !== resolved.model || !native.enabled) {
    return { kind: 'direct', target, label, error: resolved.error ?? stale }
  }
  return {
    kind: 'direct', label, error: resolved.error, url: endpoint(service.baseUrl),
    target: { ...target, direct: {
      serviceId: native.serviceId, revision: native.revision, model: native.model,
      personaRevision: resolved.personaRevision, memoryRevision: resolved.memoryRevision,
    } },
  }
}

export function TargetNotice({ route, settings, pet }: {
  route: Destination
  settings?: ModelSettings
  pet: Profile
}) {
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(false)
  const [failure, setFailure] = useState('')
  const pending = useRef(false)
  const authorized = !!pet.chat?.authorized
  if (route.kind === 'off') return <div className="chat-notice">{route.error}</div>
  if (route.kind !== 'direct') return null
  async function authorize(allow: boolean) {
    if (pending.current || !settings || settings.readOnly || settings.preview) return
    pending.current = true
    setBusy(true)
    setFailure('')
    try {
      await settings.save(settings.snapshot.chat!.revision, {
        type: 'authorize', petId: pet.id, generation: route.target.generation, allow,
      })
      setReview(false)
    } catch (error) {
      setFailure(chatFailure(error))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const unavailable = settings?.preview ? '浏览器只提供离线演示。' : route.error
  return <section className="chat-notice chat-target" aria-label="聊天目标">
    <div><bdi>{pet.name}</bdi> · <bdi>{route.label}</bdi> · <bdi>{route.target.direct?.model}</bdi>
      <p>{unavailable ?? (authorized ? '已授权 · 最多附带最近 6 轮' : '尚未授权，消息不会发出。')}</p>
    </div>
    {!unavailable && settings && <>
      {review && <div role="status">
        <bdi>{route.url}</bdi>
        <p>{authorized ? '撤销后将中止当前回复，清空本次会话和草稿。'
          : '授权后可发送已配置的人设和当前精灵的历史，已启用的长期事实需先预览。不希望携带旧记忆时请先到本只设置中另开空白空间。发送可能产生费用。'}</p>
      </div>}
      <div className="chat-options">
        <button disabled={settings.readOnly || busy} onClick={() => review ? void authorize(!authorized) : setReview(true)}>
          {review ? (authorized ? '确认撤销' : '确认授权') : (authorized ? '撤销授权' : '核对并授权')}
        </button>
        {review && <button disabled={busy} onClick={() => setReview(false)}>{authorized ? '取消' : '暂不授权'}</button>}
      </div>
    </>}
    {failure && <p role="alert">{failure}</p>}
  </section>
}
