// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../../../profiles/model'
import { defaultBinding, type ChatService } from '../binding'
import { ChatSettings } from './index'
import { affected, endpoint, project, validateAddress, type ModelSettings, type SaveChat } from './model'
import { PetModel } from './PetModel'

afterEach(cleanup)
const a: ChatService = {
  serviceId: 'chat-a', auth: 'bearer', protocol: 'openai', baseUrl: 'https://a.invalid/v1',
  revision: 3, targetRevision: 1, name: 'A', defaultModel: 'small', enabled: true, maxTokens: 1000,
  temperature: 0.5, credentialState: 'system',
}
const b: ChatService = { ...a, name: 'B', serviceId: 'chat-b', baseUrl: 'https://b.invalid/v1' }
function fixture() {
  const snapshot = defaults()
  snapshot.chat = { revision: 7, defaultServiceId: a.serviceId, services: [a, b] }
  snapshot.pets[0]!.chat = { ...defaultBinding(), mode: 'inherit', authorized: true }
  snapshot.pets[1]!.chat = { ...defaultBinding(), mode: 'inherit', model: 'medium' }
  const settings = {
    snapshot, save: vi.fn<SaveChat>(async (_, edit) => project(snapshot, edit)),
    status: vi.fn(async () => ({ busy: ['codex' as const], credentials: { 'chat-a': false } })),
    test: vi.fn(async () => {}), readOnly: false, preview: false,
  } satisfies ModelSettings
  return settings
}

const click = (label: string) => fireEvent.click(screen.getByText(label))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('tests only a confirmed draft, removing an old secret on an address change and never saving test data', async () => {
  const settings = fixture()
  render(<ChatSettings settings={settings} />)
  click('模型服务')
  await screen.findByText(/密钥不可用/)
  fireEvent.click(screen.getAllByText('编辑')[0]!)
  change('新密钥', 'fake-for-a')
  change('基础地址', 'https://b.invalid/v1/chat/completions')
  expect((screen.getByLabelText('新密钥') as HTMLInputElement).value).toBe('')
  change('新密钥', 'fake-for-b')
  click('测试连接')
  expect(screen.getByText(/请只回复 OK/)).toBeTruthy()
  expect(settings.test).not.toHaveBeenCalled()
  click('确认测试一次')
  await screen.findByText(/连接成功/)
  expect(settings.test).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({
    secret: 'fake-for-b', confirmed: true, service: expect.not.objectContaining({ credentialState: expect.anything() }),
  }))
  click('取消编辑')
  expect(settings.save).not.toHaveBeenCalled()
  expect(settings.snapshot.chat?.services[0]?.baseUrl).toBe(a.baseUrl)
})

it('reports only actual target changes, waits for confirmation, and preserves edits on conflict', async () => {
  const settings = fixture()
  settings.save.mockRejectedValueOnce('模型设置已变更，请刷新后重试')
  const { rerender } = render(<ChatSettings settings={settings} />)
  click('模型服务')
  await screen.findByText(/密钥不可用/)
  fireEvent.click(screen.getAllByText('编辑')[0]!)
  change('默认模型', 'large')
  click('保存服务')
  await screen.findByText('小白（正在回复）')
  expect(settings.save).not.toHaveBeenCalled()
  click('确认保存服务')
  await screen.findByText(/模型设置已变更/)
  expect((screen.getByLabelText('默认模型') as HTMLInputElement).value).toBe('large')
  expect(settings.test).not.toHaveBeenCalled()
  rerender(<ChatSettings settings={{ ...settings, snapshot: {
    ...settings.snapshot, chat: { ...settings.snapshot.chat!, revision: 8 },
  } }} />)
  click('重新加载')
  expect(screen.queryByLabelText('默认模型')).toBeNull()
})

it('requires an explicit replacement before deleting a default service and lists both affected pets', async () => {
  const settings = fixture()
  render(<ChatSettings settings={settings} />)
  click('模型服务')
  await screen.findByText(/密钥不可用/)
  fireEvent.click(screen.getAllByText('删除')[0]!)
  expect((screen.getByText('删除服务') as HTMLButtonElement).disabled).toBe(true)
  change('替代模型服务', b.serviceId)
  click('删除服务')
  await screen.findByText('小白（正在回复）、星星')
  click('确认删除服务')
  await waitFor(() => expect(settings.save).toHaveBeenCalledExactlyOnceWith(7, {
    type: 'delete', serviceId: a.serviceId, serviceRevision: a.revision, replacement: b.serviceId, confirmed: true,
  }))
})

it('supports independent model and sampling overrides, and sends only the reviewed choice', async () => {
  const settings = fixture()
  const pet = settings.snapshot.pets[1]!
  const saved = vi.fn()
  render(<PetModel settings={settings} pet={pet} grouped lock={vi.fn()} saved={saved} />)
  click('聊天模型 · 星星')
  expect(screen.getByText(/临时副本共用原件/)).toBeTruthy()
  change('聊天方式', 'direct')
  change('指定模型服务', b.serviceId)
  change('模型覆盖', 'override')
  change('回复上限', '900')
  change('温度', '0')
  click('恢复继承模型')
  click('恢复继承回复上限')
  click('保存模型绑定')
  fireEvent.click(await screen.findByText('确认保存模型绑定'))
  await waitFor(() => expect(saved).toHaveBeenCalledOnce())
  expect(settings.save).toHaveBeenCalledExactlyOnceWith(7, {
    type: 'bind', petId: pet.id, petRevision: 0, confirmed: true,
    choice: { mode: 'direct', serviceId: 'chat-b', model: null, maxTokens: null, temperature: 0 },
  })
  expect(settings.test).not.toHaveBeenCalled()
  expect(affected(settings.snapshot, { type: 'save', service: { ...a, name: 'renamed' }, confirmed: true })).toEqual([])
})

it('only offers synthetic service data in the browser', async () => {
  const settings = { ...fixture(), snapshot: defaults(), test: undefined, status: undefined, preview: true }
  render(<ChatSettings settings={settings} />)
  click('模型服务')
  fireEvent.click(await screen.findByText('新增模拟服务'))
  expect((screen.getByLabelText('基础地址') as HTMLInputElement).disabled).toBe(true)
  expect(screen.queryByText('测试连接')).toBeNull()
  expect(screen.queryByLabelText('新密钥')).toBeNull()
})

it('scopes the session key to a confirmed save and clears it when switching to local authentication', async () => {
  const settings = fixture()
  render(<ChatSettings settings={settings} />)
  click('模型服务')
  await screen.findByText(/密钥不可用/)
  fireEvent.click(screen.getAllByText('编辑')[0]!)
  change('新密钥', 'fake-only-for-A')
  click('仅本次使用，退出应用后失效')
  click('保存服务')
  await screen.findByText('小白（正在回复）、星星')
  change('认证方式', 'none')
  change('基础地址', 'http://127.0.0.1:9999/v1')
  expect(screen.queryByText('确认保存服务')).toBeNull()
  expect(screen.queryByLabelText('新密钥')).toBeNull()
  click('保存服务')
  fireEvent.click(await screen.findByText('确认保存服务'))
  await screen.findByText('模型服务设置已保存。')
  expect(settings.save).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({
    type: 'save', secret: undefined, clear: true, confirmed: true,
  }))
  expect(JSON.stringify(settings.save.mock.calls)).not.toMatch(/fake-only-for-A|credentialState/)
  expect(settings.test).not.toHaveBeenCalled()
})

it('previews the normalized final path and blocks remote cleartext or anonymous targets before confirmation', () => {
  expect(endpoint('https://a.invalid/v1/chat/completions/')).toBe('https://a.invalid/v1/chat/completions')
  expect(validateAddress({ ...a, auth: 'none' })).toContain('回环')
  expect(validateAddress({ ...a, baseUrl: 'http://a.invalid/v1' })).toContain('回环')
  expect(validateAddress({ ...a, baseUrl: 'https://a.invalid/v1?name=a' })).toContain('固定地址')
  expect(validateAddress({ ...a, baseUrl: 'http://[::1]:8080/v1', auth: 'none' })).toBeUndefined()
})

it('binds a pet by ID when names and short IDs match, leaving the other on the global default', async () => {
  const settings = fixture()
  const first = { ...a, name: '助手', serviceId: 'one-123456' }
  const second = { ...b, name: '助手', serviceId: 'two-123456' }
  settings.snapshot.chat = { revision: 7, defaultServiceId: first.serviceId, services: [first, second] }
  const saved = vi.fn()
  const ui = render(<PetModel settings={settings} pet={settings.snapshot.pets[1]!} lock={vi.fn()} saved={saved} />)
  click('聊天模型 · 星星')
  expect(screen.getByText('跟随默认 · 助手 · one-123456')).toBeTruthy()
  change('聊天方式', 'direct')
  const options = (screen.getByLabelText('指定模型服务') as HTMLSelectElement).options
  expect(options[1]?.text).toContain('one-123456')
  expect(options[2]?.text).toContain('two-123456')
  change('指定模型服务', second.serviceId)
  expect(screen.getByText('单独指定 · 助手 · two-123456 · 未保存')).toBeTruthy()
  click('保存模型绑定')
  fireEvent.click(await screen.findByText('确认保存模型绑定'))
  await waitFor(() => expect(saved).toHaveBeenCalledOnce())
  const snapshot = await settings.save.mock.results[0]!.value
  expect(snapshot.pets[0]!.chat).toEqual(settings.snapshot.pets[0]!.chat)
  expect(snapshot.pets[1]!.chat).toMatchObject({ mode: 'direct', serviceId: second.serviceId })
  ui.rerender(<ChatSettings settings={{ ...settings, snapshot, status: undefined }} defaultOpen />)
  const card = (name: string) => screen.getByRole('group', { name }).textContent
  expect(card('助手 · one-123456')).toContain('跟随默认 · 小白')
  expect(card('助手 · one-123456')).not.toContain('星星')
  expect(card('助手 · two-123456')).toContain('单独指定 · 星星')
  expect(card('助手 · two-123456')).not.toContain('小白')
  expect(affected(snapshot, { type: 'default', serviceId: second.serviceId, confirmed: true })
    .map(pet => pet.name)).toEqual(['小白'])
  click('模型服务')
  await waitFor(() => expect(screen.queryByText('新增模型服务')).toBeNull())
  ui.rerender(<ChatSettings settings={{ ...settings, snapshot, status: undefined }} defaultOpen />)
  expect(screen.queryByText('新增模型服务')).toBeNull()
})

it('shows a stale binding, excludes disabled services and never silently selects another target', () => {
  const settings = fixture()
  settings.snapshot.chat!.services = [{ ...a, enabled: false }, b]
  const pet = settings.snapshot.pets[0]!
  pet.chat = { ...defaultBinding(), mode: 'direct', serviceId: 'deleted' }
  render(<PetModel settings={settings} pet={pet} lock={vi.fn()} saved={vi.fn()} />)
  click('聊天模型 · 小白')
  const list = screen.getByLabelText('指定模型服务') as HTMLSelectElement
  expect(list.value).toBe('deleted')
  expect(list.selectedOptions[0]?.text).toContain('原服务不可用')
  expect(list.options[2]?.disabled).toBe(true)
  change('聊天方式', 'inherit')
  expect(screen.getByText(/模型服务已停用/)).toBeTruthy()
  expect((screen.getByText('保存模型绑定') as HTMLButtonElement).disabled).toBe(true)
  expect(settings.save).not.toHaveBeenCalled()
})

it('creates a second service of the same type without replacing the default or rebinding pets', async () => {
  const settings = fixture()
  settings.snapshot.chat!.services = [a]
  const ui = render(<ChatSettings settings={settings} defaultOpen />)
  click('新增模型服务')
  change('服务名称', a.name)
  change('默认模型', 'large')
  change('基础地址', 'http://localhost:8080/v1')
  change('认证方式', 'none')
  click('保存服务')
  expect(settings.save).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByText('确认保存服务'))
  await screen.findByText('模型服务设置已保存。')
  expect(settings.save).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({
    type: 'save', service: expect.objectContaining({
      revision: 0, serviceId: '', protocol: 'openai', name: a.name, defaultModel: 'large',
    }),
  }))
  const snapshot = await settings.save.mock.results[0]!.value
  expect(snapshot.chat.services[0]).toEqual(a)
  expect(snapshot.chat.services).toHaveLength(2)
  expect(snapshot.chat.defaultServiceId).toBe(a.serviceId)
  expect(snapshot.pets).toEqual(settings.snapshot.pets)
  ui.unmount()
})
