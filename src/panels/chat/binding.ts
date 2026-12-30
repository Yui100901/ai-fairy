import type { PetId, Provider } from '../../preview/model'
import type { Profile } from '../../profiles/model'

export interface ChatParams {
  maxTokens?: number | null
  temperature?: number | null
}

// Main-window data only. Neither credentials nor their storage references are
// part of this contract. A resolved summary is not permission to send.
export interface ChatService extends ChatParams {
  vision?: boolean
  serviceId: string
  revision: number
  targetRevision: number
  name: string
  protocol: 'openai'
  baseUrl: string
  auth: 'none' | 'bearer'
  defaultModel: string
  enabled: boolean
  credentialState?: 'session' | 'system' | 'missing' | 'none'
}

// Native projection of saved settings. Draft previews use resolveChat below.
// The official generation here tracks the runtime, not the per-chat generation.
export type EffectiveChat =
  | { kind: 'off' }
  | { kind: 'official'; runtime: Provider; generation: number }
  | { kind: 'missing'; serviceId: string | null }
  | { kind: 'direct'; serviceId: string; revision: number; model: string; enabled: boolean } & ChatParams

export interface ChatConfig {
  readonly targets?: Partial<Record<PetId, EffectiveChat>>
  revision: number
  defaultServiceId: string | null
  services: ChatService[]
}

export interface ChatBinding extends ChatParams {
  readonly authorized?: boolean
  mode: 'official' | 'inherit' | 'direct' | 'off'
  serviceId: string | null
  model: string | null
  generation: number
  personaRevision: number
  memoryRevision: number
}

export function defaultChat(): ChatConfig {
  return { revision: 0, defaultServiceId: null, services: [] }
}

export function defaultBinding(): ChatBinding {
  return {
    mode: 'official', serviceId: null, model: null,
    generation: 1, personaRevision: 0, memoryRevision: 0, authorized: false,
  }
}

type ParamSource = 'service' | 'pet' | 'unsupported'

export type ResolvedChat = Pick<ChatBinding, 'generation' | 'personaRevision' | 'memoryRevision'> & {
  petId: PetId
  error?: string
} & (
  | { kind: 'off' }
  | { kind: 'official'; runtime: Provider; accountRef: string | null }
  | {
      kind: 'direct'
      serviceId: string | null
      serviceRevision: number | null
      model: string | null
      serviceSource: 'global' | 'pet'
      modelSource: 'service' | 'pet'
      maxTokens: number | null
      temperature: number | null
      maxTokensSource: ParamSource
      temperatureSource: ParamSource
    }
)

// The native owner advances generations. Keep them independent of display,
// quota, follow and TTS revisions, even when two pets use the same service.
export function resolveChat(config: ChatConfig | undefined, pet: Profile): ResolvedChat {
  const binding = pet.chat ?? { ...defaultBinding(), generation: pet.generation }
  const { generation, personaRevision, memoryRevision } = binding
  const owner = { petId: pet.id, generation, personaRevision, memoryRevision }
  const disabled = pet.enabled === false ? '请先启用这只精灵' : undefined
  if (binding.mode === 'off') return { ...owner, kind: 'off', error: '已关闭本只精灵的聊天' }
  if (binding.mode === 'official') {
    return { ...owner, kind: 'official', runtime: pet.runtime, accountRef: pet.accountRef,
      error: disabled ?? (pet.runtime === 'unbound' ? '请先绑定官方程序或选择直连模型'
        : pet.runtime === 'dsh' && !pet.dshEnabled ? '请先启用 DSH' : undefined) }
  }

  const inherit = binding.mode === 'inherit'
  const serviceId = inherit ? config?.defaultServiceId ?? null : binding.serviceId
  const service = config?.services.find(s => s.serviceId === serviceId)
  const model = binding.model ?? service?.defaultModel ?? null
  function source(key: keyof ChatParams): ParamSource {
    if (service?.[key] == null) return 'unsupported'
    return binding[key] == null ? 'service' : 'pet'
  }
  let error = disabled
  if (!error) {
    if (!serviceId) error = inherit ? '请先设置默认模型服务' : '请先选择模型服务'
    else if (!service) error = '模型服务不存在，请重新选择'
    else if (!service.enabled) error = '模型服务已停用，请启用或重新选择'
    else if (!model?.trim()) error = '请先指定模型'
    else if (service.auth === 'bearer' && service.credentialState !== 'session' && service.credentialState !== 'system') {
      error = '模型服务缺少密钥，请在小屋中设置'
    }
  }
  return {
    ...owner, kind: 'direct', serviceId, serviceRevision: service?.targetRevision ?? null, model,
    serviceSource: inherit ? 'global' : 'pet', modelSource: binding.model == null ? 'service' : 'pet',
    maxTokens: service?.maxTokens == null ? null : binding.maxTokens ?? service.maxTokens,
    maxTokensSource: source('maxTokens'),
    temperature: service?.temperature == null ? null : binding.temperature ?? service.temperature,
    temperatureSource: source('temperature'),
    error,
  }
}
