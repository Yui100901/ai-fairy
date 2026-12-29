import type { Profile } from '../profiles/model'
import type { PetId } from '../preview/model'

export type Kind = 'system' | 'openai' | 'http'
export interface Params {
  voice?: string
  language?: string
  speed?: number
  pitch?: number
  volume?: number
  emotion?: string
  instructions?: string
}
export interface Preferences extends Params {
  serviceId?: string
  disabled?: boolean
  scope?: string
}
export interface Service {
  serviceId: string
  kind: Kind
  name: string
  enabled: boolean
  revision: number
  defaults: Params
  url?: string
  model?: string
  format?: 'wav' | 'mp3'
  speed?: boolean
  instructions?: boolean // openai optional capabilities
  template?: string
  headers?: Record<string, string>
  secretHeader?: string
  audioPath?: string // http, template JSON 字符串，未设 audioPath=二进制；密钥头仅一个，openai 自动 Bearer，http 原值
  voices?: Record<string, string>
  emotions?: Record<string, string>
  minSpeed?: number
  maxSpeed?: number // 显示名 => 实际值，params 存实际值
  credential?: string // 仅标记已配置，实际引用由原生端保管
}
export interface TtsConfig {
  revision: number
  services: Service[]
  global: Preferences
}
export interface Change {
  serviceId: string
  confirmed?: boolean
  secret?: string
  sessionOnly?: boolean
  clear?: boolean
  replacement?: string
}
export interface PreviewRequest {
  config: TtsConfig
  pet?: Profile
  text: string
  change?: Change
}
export interface Request {
  chatVersions?: [number, number, number]
  line?: { libraryId: string; id: string }
  params: Required<Params>
  requestId: string
  serviceId: string
  revision: number
  petId?: PetId
  generation?: number
  text: string
  preview?: { config: TtsConfig; preferences?: Preferences; change?: Change }
}
export interface TtsApi {
  requireExplicitLineTts?: boolean
  synthesize(request: Request): Promise<ArrayBuffer>
  cancel(requestId: string): Promise<void>
  status(): Promise<Record<string, boolean>>
}
export type Field = keyof Params
export interface Resolved {
  service?: Service
  params: Required<Params>
  sources: Record<Field, 'pet' | 'global' | 'default'>
  error?: string
  warnings: string[]
  capabilities: Capabilities
}
export interface Capabilities {
  voice: boolean
  language: boolean
  speed: boolean
  pitch: boolean
  volume: boolean
  emotion: boolean
  instructions: boolean
  minSpeed: number
  maxSpeed: number
  serverVolume: boolean
}

export function initialService(kind: Kind): Service {
  if (kind === 'system') {
    return { kind, serviceId: 'system', name: '系统本地语音', enabled: true, defaults: {}, revision: 0 }
  }
  const serviceId = 'tts-' + (crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''))
  const common = { kind, serviceId, enabled: false, defaults: {}, revision: 0, format: 'wav' as const }
  return kind === 'openai'
    ? { ...common, name: 'OpenAI 兼容', url: '', model: '' }
    : {
        ...common,
        name: '自定义 HTTP',
        url: '',
        template: JSON.stringify(
          {
            content: '{{text}}',
            speaker: '{{voice}}',
            options: { rate: '{{speed}}', style: '{{emotion}}' },
          },
          null,
          2,
        ),
      }
}

export function defaultTts(): TtsConfig {
  return { services: [initialService('system')], revision: 0, global: { serviceId: 'system' } }
}

export const scopeOf = (s: Service) => JSON.stringify([s.serviceId, s.model ?? ''])
export const endpoint = (s: Service) =>
  s.kind === 'openai' ? (s.url ?? '').replace(/\/+$/, '') + '/audio/speech' : (s.url ?? '')

export function needsConfirmation(service: Service, old?: Service) {
  return (
    service.kind !== 'system' &&
    ((service.enabled && !old?.enabled) ||
      (!!old && (service.url !== old.url || service.secretHeader !== old.secretHeader)))
  )
}

const specific = ['voice', 'emotion', 'instructions'] as const
const isSpecific = (field: Field) => specific.some((name) => name === field)

export function setParam(
  prefs: Preferences,
  service: Service,
  field: Field,
  value?: string | number,
): Preferences {
  const result = { ...prefs }
  if (isSpecific(field) && value !== undefined) {
    const scope = scopeOf(service)
    if (prefs.scope !== scope) for (const k of specific) delete result[k]
    result.scope = scope
  }
  if (value === undefined) delete result[field]
  else Object.assign(result, { [field]: value })
  if (specific.every((k) => result[k] === undefined)) delete result.scope
  return result
}

function templateFields(s: Service) {
  const fields = new Set<string>()
  if (s.kind === 'http' && s.template) {
    try {
      JSON.parse(s.template, (_, v) => {
        if (typeof v === 'string') fields.add(v)
        return v
      })
    } catch {
      /* validation below reports malformed templates */
    }
  }
  return (name: Field) => fields.has('{{' + name + '}}')
}

export function capabilities(s: Service): Capabilities {
  const system = s.kind === 'system'
  const openai = s.kind === 'openai'
  const has = templateFields(s)
  return {
    voice: system || openai || has('voice'),
    language: system || has('language'),
    speed: system || (openai ? !!s.speed : has('speed')),
    pitch: system || has('pitch'),
    volume: true,
    serverVolume: has('volume'),
    emotion: openai ? !!s.instructions : has('emotion'),
    instructions: openai ? !!s.instructions : has('instructions'),
    minSpeed: system ? 0.1 : openai ? 0.25 : (s.minSpeed ?? 0.25),
    maxSpeed: system ? 10 : openai ? 4 : (s.maxSpeed ?? 4),
  }
}

const neutral = { voice: '', language: '', speed: 1, pitch: 1, volume: 100, emotion: '', instructions: '' }
const fields = Object.keys(neutral) as Field[]
const voiceMissing = (s: Service, voice: string) =>
  !!voice && !!s.voices && Object.keys(s.voices).length > 0 && !Object.values(s.voices).includes(voice)

export function speechPreferences(pet?: Profile): Preferences {
  return pet?.tts ?? (pet?.voice ? { serviceId: 'system', voice: pet.voice, scope: '["system",""]' } : {})
}

export function resolveSpeech(config: TtsConfig, pet?: Profile): Resolved {
  const prefs = speechPreferences(pet)
  const global = config.global
  const service = config.services.find((s) => s.serviceId === (prefs.serviceId ?? global.serviceId))
  const caps = capabilities(service ?? initialService('system'))
  const warnings: string[] = []
  const params = { ...neutral }
  const sources = {} as Resolved['sources']
  let error = prefs.disabled
    ? '已关闭本只精灵的朗读'
    : !service
      ? '语音服务已删除，请重新选择'
      : !service.enabled
        ? '语音服务已停用，请启用或重新选择'
        : undefined
  const scope = service && scopeOf(service)
  for (const field of fields) {
    sources[field] = 'default'
    if (!caps[field] || !service) continue
    const scoped = isSpecific(field)
    const candidates = [
      ['pet', prefs],
      ['global', global],
      ['default', service.defaults],
    ] as const
    for (const [from, values] of candidates) {
      const value = values[field]
      if (value == null) continue
      if (scoped && from !== 'default' && (values as Preferences).scope !== scope) {
        warnings.push(
          (from === 'pet' ? '本只' : '全局') +
            (field === 'voice' ? '音色' : '风格') +
            '属于其他服务或模型，需重新选择',
        )
        continue
      }
      sources[field] = from
      Object.assign(params, { [field]: value })
      break
    }
  }
  if (caps.speed) params.speed = Math.max(caps.minSpeed, Math.min(caps.maxSpeed, params.speed))
  if (service && !error) {
    if (voiceMissing(service, params.voice)) error = '音色已移除，请重新选择'
    if (service.kind === 'openai' && !params.voice) {
      // Automatic voice uses the model's configured default, never another service.
      params.voice = service.defaults.voice ?? ''
      if (!params.voice) error = '请先设置默认音色 ID'
    }
  }
  return { service, params, sources, warnings: [...new Set(warnings)], error, capabilities: caps }
}

function substitute(
  value: unknown,
  args: Record<string, string | number>,
  path: string,
  names: Set<string>,
): unknown {
  if (typeof value === 'string' && /{{|}}/.test(value)) {
    const key = value.slice(2, -2)
    if (!Object.hasOwn(args, key) || value !== '{{' + key + '}}')
      throw Error(path + ' 需要完整、已知的占位符')
    names.add(key)
    return args[key] === '' ? undefined : args[key]
  }
  if (Array.isArray(value))
    return value
      .map((v, i) => substitute(v, args, path + '[' + i + ']', names))
      .filter((v) => v !== undefined)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) => {
        if (/{{|}}/.test(k)) throw Error(path + ' 的字段名不能使用占位符')
        const field = substitute(v, args, path + '.' + k, names)
        return field === undefined ? [] : [[k, field]]
      }),
    )
  }
  return value
}

export function previewBody(s: Service, params: Required<Params>, text: string): unknown {
  if (s.kind === 'system')
    return {
      text,
      voice: params.voice,
      speed: params.speed,
      language: params.language,
      pitch: params.pitch,
      volume: params.volume,
    }
  if (s.kind === 'openai') {
    const instructions = [params.emotion, params.instructions].filter(Boolean).join('，')
    return {
      model: s.model,
      input: text,
      voice: params.voice || s.defaults.voice,
      response_format: s.format,
      ...(s.speed && { speed: params.speed }),
      ...(s.instructions && instructions && { instructions }),
    }
  }
  const names = new Set<string>()
  let template: unknown
  try {
    template = JSON.parse(s.template ?? '')
  } catch {
    throw Error('请求模板必须是有效的 JSON')
  }
  if (!template || typeof template !== 'object' || Array.isArray(template))
    throw Error('模板顶层须为 JSON 对象')
  const body = substitute(template, { ...params, model: s.model ?? '', text }, '$', names)
  if (!names.has('text')) throw Error('模板需要 {{text}} 作为完整字段值')
  return body
}

export function validateService(s: Service): string | undefined {
  if (!s.name.trim() || s.name.trim() !== s.name || [...s.name].length > 48)
    return '请输入 1 至 48 个字符的服务名称，首尾不留空白'
  if (s.kind === 'system') return
  const url = s.url ?? ''
  try {
    const u = new URL(url)
    if (
      !/^https?:\/\//i.test(url) ||
      !u.hostname ||
      u.username ||
      u.password ||
      /[?#{}\\\s]/.test(url) ||
      url.length > 2048
    )
      return '请填写固定 HTTP(S) 地址，不含凭据、查询或片段'
    if (s.kind === 'openai' && /\/audio\/speech\/*$/i.test(u.pathname))
      return '请只填 API 前缀，移除末尾的 /audio/speech'
  } catch {
    return '请填写完整 HTTP(S) 地址'
  }
  if (s.kind === 'openai') {
    if (!s.model?.trim()) return '请填写模型 ID'
    if (!s.defaults.voice?.trim()) return '请填写默认音色 ID'
  } else {
    if (s.audioPath && (s.audioPath.length > 256 || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,11}$/.test(s.audioPath)))
      return '请填写有效的音频字段路径，如 data.audio'
    const { minSpeed, maxSpeed } = capabilities(s)
    if (!(minSpeed >= 0.1 && minSpeed <= maxSpeed && maxSpeed <= 10))
      return '请检查语速范围，最小值与最大值应位于 0.1 至 10'
    try {
      previewBody(s, neutral, '示例')
    } catch (e) {
      return e instanceof Error ? e.message : '请检查请求模板'
    }
  }
}
