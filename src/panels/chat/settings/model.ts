import type { PetId } from '../../../preview/model'
import type { Profile, Snapshot } from '../../../profiles/model'
import { defaultBinding, defaultChat, resolveChat, type ChatBinding, type ChatService } from '../binding'

export type Choice = Pick<ChatBinding, 'mode' | 'serviceId' | 'model' | 'temperature' | 'maxTokens'>
export type ServiceInput = Omit<ChatService, 'credentialState'>
export type ConnectionTest = { service: ServiceInput; secret?: string; clear?: boolean; confirmed: true }
export type ChatEdit =
  | ({ type: 'save'; sessionOnly?: boolean } & ConnectionTest)
  | { type: 'delete'; serviceId: string; serviceRevision: number; replacement?: string; confirmed: true }
  | { type: 'default'; serviceId: string | null; confirmed: true }
  | { type: 'bind'; petId: PetId; petRevision: number; choice: Choice; confirmed: true }
  | { type: 'authorize'; petId: PetId; generation: number; allow: boolean }

export type ChatStatus = { credentials: Record<string, boolean>; busy: PetId[] }
export type SaveChat = (revision: number, edit: ChatEdit) => Promise<Snapshot>
export interface ModelSettings {
  solo?: boolean
  snapshot: Snapshot
  save: SaveChat
  status?: () => Promise<ChatStatus>
  test?: (revision: number, test: ConnectionTest) => Promise<void>
  preview: boolean
  readOnly: boolean
}

export function choiceOf({ mode, serviceId, model, temperature, maxTokens }: ChatBinding): Choice {
  return { mode, serviceId, model, temperature: temperature ?? null, maxTokens: maxTokens ?? null }
}

export function endpoint(baseUrl: string) {
  try {
    if (!/^https?:\/\/[^/?#]+/i.test(baseUrl) || /%(?:7b|7d|24)/i.test(baseUrl)) return ''
    const url = new URL(baseUrl)
    if (url.username || url.password || url.port === '0' || /[?#{}$\\\s]/.test(baseUrl) || !/^https?:$/.test(url.protocol)) return ''
    return url.href.replace(/\/+$/, '').replace(/(\/chat\/completions)+$/, '') + '/chat/completions'
  } catch {
    return ''
  }
}

export function validateAddress(service: ServiceInput) {
  const address = endpoint(service.baseUrl)
  if (!address) return '请填写固定地址，不含凭据、查询参数和片段'
  const authority = service.baseUrl.split('://')[1]?.split('/')[0]
  if (!authority || authority.includes('@')) return '地址不能包含用户信息'
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(authority)
  if (!local && (service.auth !== 'bearer' || !address.startsWith('https://'))) {
    return '仅本机回环地址可用 HTTP 或免密，请改用 HTTPS 和 Bearer 密钥'
  }
}

export function validateParams({ maxTokens, temperature }: Choice | ServiceInput) {
  if (maxTokens != null && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 8192)) {
    return '回复上限须为 1 到 8192 的整数'
  }
  if (temperature != null && !(temperature >= 0 && temperature <= 2)) return '温度须在 0 到 2 之间'
}

export function serviceLabel(service: ChatService, services?: ChatService[]) {
  const suffix = service.serviceId.slice(-6)
  const collision = services?.some(s => s.name === service.name && s.serviceId !== service.serviceId
    && s.serviceId.slice(-6) === suffix)
  return service.name + ' · ' + (collision ? service.serviceId : suffix)
}

export function users(snapshot: Snapshot, serviceId: string) {
  return snapshot.pets.filter(pet => {
    const resolved = resolveChat(snapshot.chat, pet)
    return resolved.kind === 'direct' && resolved.serviceId === serviceId
  })
}

// Project the change for the impact preview. This never grants permission,
// generates a real service identity or stores a key. Desktop writes always
// use the native snapshot returned by save_chat.
export function project(snapshot: Snapshot, edit: ChatEdit): Snapshot {
  const config = snapshot.chat ?? defaultChat()
  const chat = { ...config, revision: config.revision + 1, targets: undefined }
  if (edit.type === 'save') {
    const { service } = edit
    const old = config.services.find(s => s.serviceId === service.serviceId)
    const replaced = old && (old.enabled !== service.enabled || old.auth !== service.auth ||
      endpoint(old.baseUrl) !== endpoint(service.baseUrl) || edit.secret || edit.clear)
    const next = {
      ...service, revision: service.revision + 1, targetRevision: (old?.targetRevision ?? 0) + Number(!old || !!replaced),
      credentialState: old?.credentialState,
    }
    chat.services = old ? config.services.map(s => s === old ? next : s) : [...config.services, next]
  }
  if (edit.type === 'default') chat.defaultServiceId = edit.serviceId
  if (edit.type === 'delete') {
    chat.services = config.services.filter(s => s.serviceId !== edit.serviceId)
    if (config.defaultServiceId === edit.serviceId) chat.defaultServiceId = edit.replacement ?? null
  }
  function target(pet: Profile, current = config) {
    const result = resolveChat(current, pet)
    return result.kind === 'direct'
      ? JSON.stringify([result.serviceId, result.serviceRevision, result.model, result.maxTokens, result.temperature])
      : result.kind
  }
  const pets = snapshot.pets.map(p => {
    const original = p.chat ?? defaultBinding()
    let next = original
    if (edit.type === 'bind' && p.id === edit.petId) next = { ...original, ...edit.choice }
    if (edit.type === 'delete' && edit.serviceId === original.serviceId) {
      next = { ...original, serviceId: edit.replacement ?? null }
    }
    const pet = { ...p, chat: next, revision: p.revision + Number(next !== original) }
    if (target(p) !== target(pet, chat)) {
      pet.chat = { ...next, generation: original.generation + 1, authorized: false }
    }
    return pet
  })
  return { ...snapshot, chat, pets }
}

export function affected(snapshot: Snapshot, edit: ChatEdit) {
  return project(snapshot, edit).pets.filter((p, i) => p.chat?.generation !== (snapshot.pets[i]?.chat?.generation ?? 1))
}

export function chatFailure(error: unknown) {
  return typeof error === 'string' && /[\u4e00-\u9fff]/.test(error) ? error : '操作失败，请检查配置后重试。'
}
