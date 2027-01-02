// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults, type Profile } from '../../profiles/model'
import { Editor } from '../../profiles/Editor'
import { useSpeech } from '../speech'
import { defaultTts, initialService, scopeOf, type Change, type Service, type TtsApi, type TtsConfig } from '../tts'
import { TtsSettings } from './index'
import { serviceLabel } from './Parameters'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('AudioContext', class { async close() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const input = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const set = (name: string, value: string) => fireEvent.change(input(name), { target: { value } })
const click = (text: string) => fireEvent.click(screen.getByText(text))
const submit = async (text: string) => act(async () => { click(text) })
function remote(id: string): Service {
  return { ...initialService('openai'), serviceId: id, enabled: true, model: 'sample',
    url: 'https://' + id + '.example.test/v1', defaults: { voice: 'demo' } }
}

async function mount(config = defaultTts(), pets = defaults().pets) {
  const api = {
    status: vi.fn(async () => ({})), cancel: vi.fn(async () => {}),
    synthesize: vi.fn<TtsApi['synthesize']>(() => new Promise(() => {})),
  }
  const save = vi.fn<(next: TtsConfig, change?: Change) => Promise<void>>(async () => {})
  function Main({ data }: { data: TtsConfig }) {
    const speech = useSpeech(true, data, pets, api)
    return <TtsSettings config={data} pets={pets} api={api} save={save} speech={speech} readOnly={false} />
  }
  const view = render(<Main data={config} />)
  expect(api.status).not.toHaveBeenCalled()
  click('语音服务')
  await screen.findByText('全局朗读')
  return { api, save, refresh: (data: TtsConfig) => view.rerender(<Main data={data} />) }
}

const row = (service: Service) => within(screen.getByRole('group', { name: serviceLabel(service) }))

it('separates authorizing, previewing and saving a new endpoint, and can cancel or recover without system voices', async () => {
  const { api, save } = await mount()
  click('新增 OpenAI 兼容')
  expect(input('启用此服务').checked).toBe(false)
  set('Base URL', 'http://localhost:8091/proxy/v1/audio/speech')
  expect(screen.getByText(/请只填 API 前缀/)).toBeTruthy()
  set('Base URL', 'http://localhost:8091/proxy/v1/')
  set('模型 ID', 'model')
  set('音色 ID', 'model/' + 'v'.repeat(60))
  set('API Key', 'fixture-only')
  fireEvent.click(input('新密钥仅本次使用'))
  fireEvent.click(input('启用此服务'))
  expect(screen.getByText('http://localhost:8091/proxy/v1/audio/speech')).toBeTruthy()
  expect(screen.getByText('保存服务').matches(':disabled')).toBe(true)
  set('试听短句', '只发送这句话')
  click('试听')
  expect(api.synthesize).not.toHaveBeenCalled()
  click('取消试听')
  click('试听')
  set('Base URL', 'http://localhost:8091/other')
  expect(screen.queryByText('确认发送试听')).toBeNull()
  expect(input('试听短句').value).toBe('只发送这句话')
  set('API Key', 'fixture-only')
  click('试听')
  click('确认发送试听')
  expect(screen.getByText('合成中…')).toBeTruthy()
  const request = api.synthesize.mock.calls[0]![0]
  expect(request.text).toBe('只发送这句话')
  expect(request.preview?.change).toMatchObject({ confirmed: true, secret: 'fixture-only', sessionOnly: true })
  expect(JSON.stringify(request.preview?.config)).not.toContain('fixture-only')
  expect(document.body.textContent).not.toContain('fixture-only')
  expect(save).not.toHaveBeenCalled()
  click('停止试听')
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(request.requestId)
  api.synthesize.mockRejectedValueOnce('ttsAuth')
  click('试听')
  await submit('确认发送试听')
  expect(screen.getByRole('alert').textContent).toContain('认证失败')
  set('API Key', 'new-fixture')
  fireEvent.click(screen.getByLabelText(/确认此目标/))
  await submit('保存服务')
  expect(api.synthesize).toHaveBeenCalledTimes(2)
  const [saved, change] = save.mock.calls[0]!
  expect(saved.global.serviceId).toBe('system')
  expect(saved.services[1]).toMatchObject({ kind: 'openai', enabled: true, model: 'model' })
  expect(change).toMatchObject({ secret: 'new-fixture', sessionOnly: true, confirmed: true })
  expect(JSON.stringify(saved)).not.toContain('new-fixture')
})

it('validates duplicate and protected headers, custom request fields, typed substitutions and the Base64 path', async () => {
  const { api, save } = await mount()
  click('新增自定义 HTTP')
  set('请求地址', 'http://192.0.2.1/api')
  set('JSON 请求模板', '{"text":"{{text}}","rate":"before {{speed}}"}')
  expect(screen.getByText(/\$\.rate 需要完整/)).toBeTruthy()
  set('JSON 请求模板', '{"text":"{{text}}","rate":"{{speed}}","style":"{{emotion}}","volume":"{{volume}}"}')
  set('响应类型', 'json')
  set('音频字段路径', 'bad..path')
  expect(screen.getByText(/请填写有效的音频字段路径/)).toBeTruthy()
  set('音频字段路径', 'data.audio')
  click('添加普通请求头')
  set('普通请求头名称 1', 'Authorization')
  expect(input('普通请求头值 1').disabled).toBe(true)
  expect(screen.getByText(/认证信息请使用敏感请求头/)).toBeTruthy()
  set('普通请求头名称 1', 'X-Client')
  set('普通请求头值 1', 'demo')
  click('添加普通请求头')
  set('普通请求头名称 2', 'x-client')
  set('普通请求头值 2', 'two')
  expect(screen.getByText(/普通请求头的名称重复/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('移除普通请求头 2'))
  set('敏感请求头名称', 'X-Token')
  set('敏感请求头的值', 'private-fixture')
  click('添加情感映射')
  set('情感映射名称 1', '活泼')
  set('情感映射值 1', 'bright')
  set('情感', 'bright')
  set('语速', '1.2')
  set('音量', '0')
  set('试听短句', '长'.repeat(201))
  expect(screen.queryByText('请求预览')).toBeNull()
  set('试听短句', '包含 "{{voice}}" 和换行\n结束')
  expect(screen.getByText(/明文 HTTP/)).toBeTruthy()
  expect(screen.getByText(/服务端应用音量/)).toBeTruthy()
  click('请求预览')
  const body = document.querySelector('pre')!.textContent!
  expect(JSON.parse(body)).toEqual({ text: '包含 "{{voice}}" 和换行\n结束', rate: 1.2, volume: 0, style: 'bright' })
  expect(body).not.toMatch(/private-fixture|X-Token|X-Client/)
  await submit('保存服务')
  expect(save.mock.calls[0]![0].services[1]).toMatchObject({
    enabled: false, audioPath: 'data.audio', headers: { 'X-Client': 'demo' }, defaults: { speed: 1.2, volume: 0 },
  })
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('keeps same-name endpoints distinct, shows affected pets, and replaces references in one confirmed save', async () => {
  const [a, b] = [remote('north'), remote('south')]
  const config = defaultTts()
  config.services.push(a, b)
  config.global = { serviceId: a.serviceId, voice: 'old', scope: scopeOf(a) }
  const pets = defaults().pets
  pets[1]!.tts = { serviceId: a.serviceId, speed: 1.2 }
  const { save, api } = await mount(config, pets)
  expect(row(a).getByText('默认服务')).toBeTruthy()
  expect(row(a).getByText('跟随默认 · 小白')).toBeTruthy()
  expect(row(a).getByText('单独指定 · 星星')).toBeTruthy()
  expect(row(config.services[0]!).queryByText('删除')).toBeNull()
  fireEvent.click(row(b).getByText('设为默认'))
  expect(input('默认语音服务').value).toBe('south')
  expect(screen.getByText('跟随全局服务 · 小白')).toBeTruthy()
  expect(screen.getAllByText(/其他服务或模型/).length).toBeGreaterThan(0)
  click('取消编辑')
  fireEvent.click(row(a).getByText('删除'))
  expect(screen.getByText(/正在使用 · 全局默认、小白、星星/)).toBeTruthy()
  expect(screen.getByText('确认删除').matches(':disabled')).toBe(true)
  click('取消删除')
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(row(a).getByText('删除'))
  set('替代服务', b.serviceId)
  save.mockRejectedValueOnce(new Error('internal'))
  await submit('确认删除')
  expect(screen.getByRole('alert').textContent).toContain('未保存')
  expect(config.global.serviceId).toBe('north')
  await submit('确认删除')
  const [next, change] = save.mock.calls[1]!
  expect(change).toEqual({ serviceId: 'north', replacement: 'south' })
  expect(next.services.map(s => s.serviceId)).toEqual(['system', 'south'])
  expect(next.global.serviceId).toBe('south')
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('requires a new credential choice after a target edit, drops old model defaults and prevents stale commits', async () => {
  const config = defaultTts()
  const service = { ...remote('local'), credential: 'system-' + '0'.repeat(32) }
  config.services.push(service)
  const { api, refresh, save } = await mount(config)
  fireEvent.click(row(service).getByText('编辑与试听'))
  set('API Key', 'fixture')
  set('Base URL', 'https://new.example.test/v1')
  expect(input('API Key').value).toBe('')
  expect(screen.getByText(/目标已改变/)).toBeTruthy()
  fireEvent.click(input('清除旧凭据，改为免密'))
  set('模型 ID', 'replacement')
  expect(input('音色 ID').value).toBe('')
  expect(screen.getByText(/模型已更改/)).toBeTruthy()
  set('音色 ID', 'speaker')
  fireEvent.click(screen.getByLabelText(/确认此目标/))
  click('试听')
  click('确认发送试听')
  set('音色 ID', 'speaker-b')
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(api.synthesize.mock.calls[0]![0].requestId)
  click('试听')
  click('确认发送试听')
  click('取消编辑')
  expect(api.cancel).toHaveBeenCalledTimes(2)
  fireEvent.click(row(service).getByText('编辑与试听'))
  fireEvent.click(input('启用此服务'))
  expect(screen.getByText('保存服务').matches(':disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText(/确认停用/))
  expect(screen.getByText('保存服务').matches(':disabled')).toBe(false)
  await act(async () => refresh({ ...config, revision: 1 }))
  expect(screen.getByText('保存服务').matches(':disabled')).toBe(true)
  click('重新加载')
  expect(save).not.toHaveBeenCalled()
  expect(api.synthesize).toHaveBeenCalledTimes(2)
})

async function editPet(pet: Profile, config: TtsConfig) {
  const save = vi.fn(async () => {})
  const api = {
    status: vi.fn(async () => ({})), cancel: vi.fn(async () => {}),
    synthesize: vi.fn<TtsApi['synthesize']>(() => new Promise(() => {})),
  }
  function Dialog() {
    const speech = useSpeech(true, config, defaults().pets.map(p => p.id === pet.id ? pet : p), api)
    return <Editor original={pet} persistent={false} group={{ mode: 'sync', copies: [1] }} tts={config} speech={speech} ttsApi={api}
      onSave={save} onClose={vi.fn()} />
  }
  const view = render(<Dialog />)
  fireEvent.click(screen.getByRole('tab', { name: '语音' }))
  await screen.findByLabelText('朗读服务')
  return { save, api, ...view }
}

it('distinguishes same-name, same-suffix services and never changes another pet or the global default', async () => {
  const [a, b] = [remote('north-123456'), remote('south-123456')]
  const config = defaultTts()
  config.services.push(a, b)
  config.global = { serviceId: a.serviceId }
  const [one, two] = defaults().pets
  const first = await editPet(one!, config)
  expect(screen.getByText('跟随默认 · OpenAI 兼容 · north-123456')).toBeTruthy()
  set('朗读服务', 'assigned')
  expect(screen.getByRole('option', { name: /north-123456 · sample（默认）/ })).toBeTruthy()
  set('指定语音服务', b.serviceId)
  expect(screen.getByText('单独指定 · OpenAI 兼容 · south-123456')).toBeTruthy()
  await submit('保存')
  expect(first.save).toHaveBeenCalledExactlyOnceWith(one, { tts: { serviceId: b.serviceId } })
  expect(first.api.synthesize).not.toHaveBeenCalled()
  first.unmount()
  const second = await editPet(two!, config)
  expect(input('朗读服务').value).toBe('follow')
  set('朗读服务', 'assigned')
  await submit('保存')
  expect(second.save).toHaveBeenCalledExactlyOnceWith(two, { tts: { serviceId: a.serviceId } })
  expect(second.api.synthesize).not.toHaveBeenCalled()
  expect(config.global).toEqual({ serviceId: a.serviceId })
  second.unmount()
  await mount(config, [{ ...one!, tts: { serviceId: b.serviceId } }, { ...two!, tts: { serviceId: a.serviceId } }])
  const north = within(screen.getByRole('group', { name: /north-123456/ }))
  const south = within(screen.getByRole('group', { name: /south-123456/ }))
  expect(north.getByText('单独指定 · 星星')).toBeTruthy()
  expect(south.getByText('单独指定 · 小白')).toBeTruthy()
  expect(south.queryByText('默认服务')).toBeNull()
})

it('respects the system-inclusive native limit and lets users repair an unavailable default', async () => {
  const config = defaultTts()
  config.services.push(...Array.from({ length: 31 }, (_, i) => remote('service-' + i)))
  config.global = { serviceId: 'missing' }
  const { save, api } = await mount(config)
  expect(screen.getByText('新增 OpenAI 兼容').matches(':disabled')).toBe(true)
  expect(screen.getByText('新增自定义 HTTP').matches(':disabled')).toBe(true)
  expect(screen.getByText(/默认服务不存在/)).toBeTruthy()
  click('全局朗读')
  expect(input('默认语音服务').value).toBe('missing')
  expect(screen.getByText('保存全局设置').matches(':disabled')).toBe(true)
  set('默认语音服务', 'system')
  await submit('确认切换默认服务')
  expect(save.mock.calls[0]![0].global).toEqual({ serviceId: 'system' })
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('shows a disabled or removed assignment without silently routing to the default', async () => {
  const config = defaultTts()
  const service = { ...remote('disabled'), enabled: false }
  config.services.push(service)
  for (const serviceId of [service.serviceId, 'gone']) {
    const pet = { ...defaults().pets[0]!, tts: { serviceId } }
    const dialog = await editPet(pet, config)
    expect(input('指定语音服务').value).toBe(serviceId)
    expect((screen.getByRole('option', { name: /已停用/ }) as HTMLOptionElement).disabled).toBe(true)
    expect(screen.getByText(/请在「对话设置 → 语音模型与朗读」中启用服务/)).toBeTruthy()
    expect(screen.queryByText('试听')?.matches(':enabled')).not.toBe(true)
    expect(dialog.api.synthesize).not.toHaveBeenCalled()
    expect(dialog.save).not.toHaveBeenCalled()
    dialog.unmount()
  }
})

it('preserves legacy local voice routing until the user explicitly follows the default', async () => {
  const config = defaultTts()
  const service = remote('cloud')
  config.services.push(service)
  config.global = { serviceId: service.serviceId }
  const pet = { ...defaults().pets[0]!, voice: 'legacy' }
  const { save, api } = await editPet(pet, config)
  expect(input('指定语音服务').value).toBe('system')
  expect(screen.getByText('单独指定 · 系统本地语音 · 本机')).toBeTruthy()
  click('恢复全部继承')
  expect(screen.getByText('跟随默认 · OpenAI 兼容 · cloud')).toBeTruthy()
  await submit('保存')
  expect(save).toHaveBeenCalledExactlyOnceWith(pet, { tts: {} })
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('can open on first visit and leaves a manually collapsed manager closed on rerender', async () => {
  const config = defaultTts()
  const pets = defaults().pets
  const api = { status: vi.fn(async () => ({})), cancel: vi.fn(), synthesize: vi.fn() }
  const save = vi.fn()
  function Page() {
    const speech = useSpeech(true, config, pets, api)
    return <TtsSettings defaultOpen config={config} pets={pets} api={api} speech={speech} save={save} readOnly={false} />
  }
  const ui = render(<Page />)
  expect(screen.getByRole('button', { name: '全局朗读' })).toBeTruthy()
  const panel = screen.getByText('语音服务').closest('details')!
  expect(panel.open).toBe(true)
  await act(async () => {
    click('语音服务')
    fireEvent(panel, new Event('toggle'))
  })
  ui.rerender(<Page />)
  expect(panel.open).toBe(false)
  expect(screen.queryByText('全局朗读')).toBeNull()
  expect(api.status).toHaveBeenCalledOnce()
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('previews only the edited pet, restores overrides independently and keeps explicit zero and neutral choices', async () => {
  const service = { ...remote('alice'), speed: true, instructions: true }
  const config = defaultTts()
  config.services.push(service)
  config.global = { serviceId: service.serviceId, scope: scopeOf(service), voice: 'shared', speed: 0.9, emotion: 'happy' }
  const pet = { ...defaults().pets[0]!, tts: { speed: 1.2 } }
  const { save, api } = await editPet(pet, config)
  expect(screen.getByText(/临时副本共用原件语音/)).toBeTruthy()
  expect(input('语速').value).toBe('1.2')
  fireEvent.click(screen.getByLabelText('恢复继承语速'))
  expect(screen.getByText('0.9×')).toBeTruthy()
  for (const key of ['音量', '音色', '情感']) fireEvent.click(screen.getByLabelText('自定义' + key))
  set('音量', '0')
  set('音色 ID', '')
  set('情感', '')
  set('试听短句', '测试声音')
  click('试听')
  click('确认发送试听')
  const request = api.synthesize.mock.calls[0]![0]
  const expected = { volume: 0, emotion: '', voice: '', scope: scopeOf(service) }
  expect(request.preview?.preferences).toEqual(expected)
  expect(request.params).toMatchObject({ speed: 0.9, volume: 0, voice: 'demo', emotion: '' })
  expect(save).not.toHaveBeenCalled()
  click('停止试听')
  await submit('保存')
  expect(save).toHaveBeenCalledExactlyOnceWith(pet, { tts: expected })
  expect(config.global.voice).toBe('shared')
  expect(pet.tts).toEqual({ speed: 1.2 })
})

it('supports per-pet opt-out and restoring inheritance without copying effective values', async () => {
  const config = defaultTts()
  const pet = { ...defaults().pets[0]!, tts: { speed: 1.2, serviceId: 'system' } }
  const first = await editPet(pet, config)
  set('朗读服务', 'off')
  expect(screen.queryByText('试听')).toBeNull()
  await submit('保存')
  expect(first.save).toHaveBeenCalledWith(pet, { tts: { ...pet.tts, disabled: true } })
  first.unmount()
  const second = await editPet(pet, config)
  click('恢复全部继承')
  expect(input('朗读服务').value).toBe('follow')
  await submit('保存')
  expect(second.save).toHaveBeenCalledWith(pet, { tts: {} })
  expect(second.api.synthesize).not.toHaveBeenCalled()
})

it('reselects a missing system voice by searching local IDs and stops an unsaved preview on dialog close', async () => {
  const speak = vi.fn()
  const cancel = vi.fn()
  vi.stubGlobal('SpeechSynthesisUtterance', class {})
  vi.stubGlobal('speechSynthesis', { getVoices: () => [
    { voiceURI: 'key-a', name: '同名', lang: 'zh-CN', localService: true },
    { voiceURI: 'key-b', name: '同名', lang: 'zh-CN', localService: true },
    { voiceURI: 'online', name: '在线', lang: 'zh-CN', localService: false },
  ], speak, cancel })
  const config = defaultTts()
  const pet = { ...defaults().pets[0]!, tts: { voice: 'gone', scope: scopeOf(config.services[0]!) } }
  const { save, api, unmount } = await editPet(pet, config)
  expect(screen.getByText('试听').matches(':disabled')).toBe(true)
  expect(screen.queryByText(/在线/)).toBeNull()
  set('搜索音色', 'key-b')
  expect(screen.queryByText(/key-a/)).toBeNull()
  set('选择音色', 'key-b')
  click('试听')
  expect(speak.mock.calls[0]![0].voice.voiceURI).toBe('key-b')
  expect(screen.getByText('播放中…')).toBeTruthy()
  unmount()
  expect(cancel).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('keeps the audition text but cancels confirmation and pending synthesis when leaving the voice tab', async () => {
  const config = defaultTts()
  const service = remote('alice')
  config.services.push(service)
  config.global = { serviceId: service.serviceId }
  const { api, save } = await editPet(defaults().pets[0]!, config)
  function switchBack() {
    for (const name of ['基础设置', '语音']) fireEvent.click(screen.getByRole('tab', { name }))
  }
  set('试听短句', '保留这一句')
  click('试听')
  switchBack()
  expect(input('试听短句').value).toBe('保留这一句')
  expect(screen.queryByText('确认发送试听')).toBeNull()
  expect(api.synthesize).not.toHaveBeenCalled()
  click('试听')
  click('确认发送试听')
  expect(api.synthesize).toHaveBeenCalledOnce()
  switchBack()
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(input('试听短句').value).toBe('保留这一句')
  expect(save).not.toHaveBeenCalled()
})

it('keeps an unsent sample but drops its confirmation when the window is hidden', async () => {
  const config = defaultTts()
  const service = remote('alice')
  config.services.push(service)
  config.global.serviceId = service.serviceId
  const { api } = await mount(config)
  click('全局朗读')
  set('试听短句', '未发送')
  click('试听')
  expect(screen.getByText('确认发送试听')).toBeTruthy()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try { fireEvent(document, new Event('visibilitychange')) } finally { hidden.mockRestore() }
  fireEvent(document, new Event('visibilitychange'))
  expect(input('试听短句').value).toBe('未发送')
  expect(screen.queryByText('确认发送试听')).toBeNull()
  expect(api.synthesize).not.toHaveBeenCalled()
})
