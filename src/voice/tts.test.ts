import { expect, it } from 'vitest'
import { defaults } from '../profiles/model'
import {
  capabilities, defaultTts, endpoint, initialService, needsConfirmation, previewBody,
  resolveSpeech, scopeOf, setParam, validateService, type Preferences, type Service,
} from './tts'

function compatible(id: string): Service {
  return {
    ...initialService('openai'), serviceId: id, enabled: true, url: 'http://localhost:8091/path/v1/',
    model: 'voice-model', defaults: { voice: 'model:' + id.repeat(140) }, speed: true, instructions: true,
  }
}

it('keeps model-scoped choices out of other services and applies explicit neutral values', () => {
  const a = compatible('a')
  const b = compatible('b')
  const config = defaultTts()
  config.services.push(a, b)
  config.global = { serviceId: 'a', voice: 'alice', scope: scopeOf(a), speed: 0.9, volume: 77, emotion: 'happy' }
  const [one, two] = defaults().pets
  const pet = (tts: Preferences) => resolveSpeech(config, { ...two!, tts })
  expect(resolveSpeech(config, one).params).toMatchObject({ speed: 0.9, voice: 'alice' })
  expect(pet({ speed: 1.2 }).sources).toMatchObject({ speed: 'pet', voice: 'global' })
  expect(pet({ serviceId: 'b', volume: 0, speed: 1 }).params).toMatchObject({
    voice: b.defaults.voice, emotion: '', volume: 0, speed: 1,
  })
  const override = { scope: scopeOf(a), voice: '', emotion: '', speed: 1.2 }
  expect(pet(override).params).toMatchObject({ voice: a.defaults.voice, emotion: '', speed: 1.2 })
  expect(pet(setParam(override, a, 'speed', undefined)).params.speed).toBe(0.9)
  const next = { ...a, model: 'next', defaults: { voice: 'bob' } }
  config.services[1] = next
  expect(pet(override).params.voice).toBe('bob')
  expect(pet(override).warnings.length).toBeGreaterThan(0)
  expect(setParam(override, next, 'voice', 'new')).toEqual({ speed: 1.2, voice: 'new', scope: scopeOf(next) })
  expect(pet({ disabled: true }).error).toContain('关闭')
  expect(pet({ serviceId: 'gone' }).error).toContain('选择')
  b.enabled = false
  expect(pet({ serviceId: 'b' }).error).toContain('停用')
  expect(resolveSpeech(config, { ...one!, voice: '系统旧音色' }).service?.serviceId).toBe('system')
})

it('previews the exact typed custom payload with no expansion inside input and no secret headers', () => {
  const s = { ...initialService('http'), enabled: true, url: 'http://localhost:8091/raw', maxSpeed: 1.2,
    secretHeader: 'X-Key', headers: { 'X-App': 'application' }, audioPath: 'data.audio',
    template: JSON.stringify({ say: '{{text}}', optional: '{{voice}}', settings: ['{{speed}}','{{volume}}'] }) }
  const text = '测试 "{{voice}}"\n下一行\\。'
  const config = defaultTts()
  config.services.push(s)
  config.global = { serviceId: s.serviceId, speed: 1.8, volume: 0 }
  expect(validateService(s)).toBeUndefined()
  expect(capabilities(s)).toMatchObject({ serverVolume: true, speed: true, pitch: false })
  expect(previewBody(s, resolveSpeech(config).params, text)).toEqual({ say: text, settings: [1.2, 0] })
  for (const template of ['[]', '{}', '{', '{"x":"{{text}}后缀"}', '{"{{voice}}":"{{text}}"}',
    '{"x":"{{text}}","more":"{{expression}}"}']) expect(validateService({ ...s, template })).toBeTruthy()
  expect(validateService({ ...s, audioPath: 'data..audio' })).toBeTruthy()
})

it('sends only declared OpenAI options and confirms destination changes', () => {
  const s = compatible('a')
  const input = '你好'
  const params = { ...resolveSpeech(defaultTts()).params, voice: 'v', speed: 1.2, emotion: 'calm', instructions: '轻声' }
  expect(endpoint(s)).toBe('http://localhost:8091/path/v1/audio/speech')
  expect(validateService({ ...s, url: endpoint(s) })).toContain('前缀')
  expect(validateService({ ...s, url: 'file:///invalid' })).toBeTruthy()
  expect(needsConfirmation({ ...s, enabled: false })).toBe(false)
  expect(needsConfirmation(s)).toBe(true)
  expect(needsConfirmation({ ...s, name: '同一服务' }, s)).toBe(false)
  expect(needsConfirmation({ ...s, url: 'https://example.test/v1' }, s)).toBe(true)
  const simple = { input, model: s.model, voice: 'v', response_format: 'wav' }
  expect(previewBody(s, params, input)).toEqual({ ...simple, speed: 1.2, instructions: 'calm，轻声' })
  expect(previewBody({ ...s, speed: false, instructions: false }, params, input)).toEqual(simple)
})
