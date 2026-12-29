import { expect, it } from 'vitest'
import { defaults, type Profile } from '../../profiles/model'
import { defaultBinding, defaultChat, resolveChat, type ChatConfig, type ChatService } from './binding'

const a: ChatService = {
  serviceId: 'service-a', name: '本机', baseUrl: 'http://127.0.0.1:8080/v1',
  protocol: 'openai', auth: 'none', enabled: true, revision: 3, targetRevision: 2, defaultModel: 'small',
}
const b = { ...a, serviceId: 'service-b', revision: 1, targetRevision: 1, defaultModel: 'large' }
const config: ChatConfig = { revision: 3, defaultServiceId: a.serviceId, services: [a, b] }
const [first, second] = defaults().pets
const one: Profile = { ...first!, chat: { ...defaultBinding(), mode: 'inherit', generation: 5 } }
const two: Profile = {
  ...second!, appearance: one.appearance,
  chat: { ...defaultBinding(), mode: 'inherit', model: 'medium', generation: 7 },
}

it('keeps both first-run and legacy pets on their official runtime without configuring a service', () => {
  const snapshot = defaults()
  expect(snapshot.schemaVersion).toBe(7)
  expect(snapshot.chat).toEqual(defaultChat())
  expect(snapshot.chat?.services).toEqual([])
  expect(resolveChat(config, snapshot.pets[0]!)).toMatchObject({ kind: 'official', runtime: 'codex' })
  const old = { ...second!, generation: 4, chat: undefined }
  expect(resolveChat(undefined, old)).toMatchObject({ kind: 'official', generation: 4, runtime: 'antigravity' })
})

it('resolves the service and the model independently for two pets wearing one look', () => {
  expect(resolveChat(config, one)).toMatchObject({
    petId: 'codex', serviceId: a.serviceId, serviceRevision: 2, serviceSource: 'global',
    model: 'small', modelSource: 'service', generation: 5, error: undefined,
  })
  const changed = { ...config, defaultServiceId: b.serviceId }
  expect(resolveChat(changed, one)).toMatchObject({ serviceId: b.serviceId, model: 'large' })
  expect(resolveChat(changed, two)).toMatchObject({
    petId: 'antigravity', serviceId: b.serviceId, serviceRevision: 1, serviceSource: 'global',
    model: 'medium', modelSource: 'pet', generation: 7,
  })
  const pinned = { ...two, chat: { ...two.chat!, mode: 'direct' as const, serviceId: a.serviceId, model: null } }
  expect(resolveChat(changed, pinned)).toMatchObject({
    serviceId: a.serviceId, serviceSource: 'pet', model: 'small', modelSource: 'service',
  })
})

it('never silently retargets a missing, deleted, disabled or locked model service', () => {
  const pinned = { ...one, chat: { ...one.chat!, mode: 'direct' as const, serviceId: a.serviceId } }
  expect(resolveChat(undefined, one).error).toContain('默认')
  expect(resolveChat({ ...config, services: [b], defaultServiceId: b.serviceId }, pinned))
    .toMatchObject({ kind: 'direct', serviceId: a.serviceId, model: null, error: expect.stringContaining('不存在') })
  expect(resolveChat({ ...config, services: [{ ...a, enabled: false }] }, pinned).error).toContain('停用')
  expect(resolveChat({ ...config, services: [{ ...a, auth: 'bearer', credentialState: 'missing' }] }, one).error)
    .toContain('密钥')
  expect(resolveChat(config, { ...one, chat: { ...one.chat!, mode: 'off' } }).kind).toBe('off')
  const whale: Profile = { ...one, id: 'dsh', runtime: 'dsh' }
  expect(resolveChat(config, { ...whale, enabled: false }).error).toContain('启用')
  expect(resolveChat(config, whale).error).toBeUndefined()
  expect(resolveChat(config, { ...whale, chat: defaultBinding() }).error).toContain('DSH')
})

it('excludes private fields and unrelated software, account, appearance and voice changes from direct summaries', () => {
  const summary = resolveChat(config, one)
  expect(resolveChat(config, {
    ...one, name: '改名', appearance: 'antigravity', app: 'dsh', revision: 99,
    accountRef: 'other-account', runtime: 'antigravity', generation: 88, voice: 'other-voice',
  })).toEqual(summary)
  expect(Object.keys(summary)).not.toContain('baseUrl')
  expect(Object.keys(summary)).not.toContain('credentialState')
  expect(Object.keys(summary)).not.toContain('accountRef')
})

it('uses the effective revision and drops unsupported settings even if a previous service allowed them', () => {
  const service = { ...a, maxTokens: 1024, temperature: 0.7 }
  const params = { ...one, chat: { ...one.chat!, maxTokens: 256, temperature: 0 } }
  const original = { ...config, services: [service, b] }
  expect(resolveChat(original, params)).toMatchObject({
    serviceRevision: a.targetRevision, maxTokens: 256, maxTokensSource: 'pet', temperature: 0, temperatureSource: 'pet',
  })
  const renamed = { ...service, revision: service.revision + 1, name: '本机 2' }
  expect(resolveChat({ ...config, services: [renamed] }, params)).toEqual(resolveChat(original, params))
  expect(resolveChat(original, { ...params, chat: { ...params.chat!, maxTokens: null } })).toMatchObject({
    maxTokens: 1024, maxTokensSource: 'service', temperature: 0, temperatureSource: 'pet',
  })
  expect(resolveChat({ ...original, defaultServiceId: b.serviceId }, params)).toMatchObject({
    maxTokens: null, maxTokensSource: 'unsupported', temperature: null, temperatureSource: 'unsupported',
  })
})
