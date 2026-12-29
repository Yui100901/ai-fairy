// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults, type Snapshot } from '../../../profiles/model'
import { defaultBinding } from '../binding'
import { ChatPanel } from '../ChatPanel'
import type { ChatApi } from '../api'
import type { VoiceApi } from '../../../voice/api'
import { invoke } from '@tauri-apps/api/core'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }))
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks() })

function mount(revision = 2, authorized = true) {
  const snapshot: Snapshot = defaults()
  snapshot.groups = { codex: { mode: 'sync', copies: [1, 1] } }
  snapshot.pets[0]!.group = snapshot.groups.codex
  snapshot.pets[0]!.chat = { ...defaultBinding(), mode: 'inherit', memoryRevision: revision, authorized }
  snapshot.chat = {
    revision: 3, defaultServiceId: 'local',
    services: [{ serviceId: 'local', name: '本地', defaultModel: 'mock', auth: 'none',
      baseUrl: 'http://127.0.0.1:4040', protocol: 'openai', revision: 1, targetRevision: 1, enabled: true }],
    targets: { codex: { kind: 'direct', serviceId: 'local', model: 'mock', revision: 1, enabled: true } },
  }
  const send = vi.fn<ChatApi['send']>(async (_, __, delta) => delta('本地回答'))
  const start = vi.fn<VoiceApi['start']>(async () => ({ finish: async () => '模拟录音' }))
  const props = { pets: snapshot.pets, focus: { petId: 'codex' as const, serial: 1 },
    onClose: vi.fn(), voice: { start },
    api: { send, cancel: vi.fn(async () => {}), reset: vi.fn(async () => {}) },
    modelSettings: { snapshot, save: vi.fn(async () => snapshot), preview: false, readOnly: false },
  }
  return { ...render(<ChatPanel {...props} />), send, props, start }
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const write = (value: string) => fireEvent.change(screen.getByLabelText('写给小白'), { target: { value } })

it('previews locally, cancels when text changes, and only attaches confirmed versions to a single request', async () => {
  vi.mocked(invoke).mockResolvedValue({ previewId: 'proof', enabled: true,
    facts: [{ id: 'one', topic: '饮料', text: '无糖茶' }] })
  const { send } = mount()
  write('我的饮料')
  click('发送')
  await screen.findByText(/饮料 · 无糖茶/)
  expect(send).not.toHaveBeenCalled()
  write('我的饮料偏好')
  expect(screen.queryByText('确认发送')).toBeNull()
  click('发送')
  await screen.findByText(/饮料 · 无糖茶/)
  await act(async () => click('确认发送'))
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ previewId: 'proof' }), '我的饮料偏好', expect.any(Function))
  expect(screen.getByText('已采用 1 条记忆')).toBeTruthy()
  write('第二轮')
  click('发送')
  await act(async () => click('本轮不用记忆并发送'))
  expect(send.mock.calls[1]![0].omitMemory).toBe(true)
  expect(send.mock.calls[1]![0].previewId).toBeUndefined()
})

it('opens an editable fact from user words, never writes the model answer or saves a cancelled suggestion', async () => {
  vi.mocked(invoke).mockResolvedValue({ enabled: false, petId: 'codex', sessionOnly: false, revision: 0, personaRevision: 0, memoryRevision: 0 })
  const speak = vi.fn()
  vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [
    { name: '本机', voiceURI: 'local', lang: 'zh', localService: true },
  ] })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  const { send } = mount(0)
  write('请记住我爱喝茶')
  await act(async () => click('发送'))
  expect(invoke).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledOnce()
  click('朗读')
  expect(speak).toHaveBeenCalledOnce()
  await act(async () => click('确认要记住的内容'))
  expect((screen.getByLabelText('确认事实') as HTMLTextAreaElement).value).toBe('我爱喝茶')
  click('取消')
  expect(invoke).toHaveBeenCalledOnce()
  await act(async () => click('确认要记住的内容'))
  fireEvent.change(screen.getByLabelText('主题'), { target: { value: '饮料' } })
  await act(async () => click('开启并记住'))
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'edit_private')).toHaveLength(1)
  expect(invoke).toHaveBeenLastCalledWith('edit_private', expect.objectContaining({
    petId: 'codex', edit: expect.objectContaining({ topic: '饮料', text: '我爱喝茶', enable: true }),
  }))
})

it('locks no-key voice to its real recipient, cancels on rotation and forbids unconfirmed automatic sends', async () => {
  const { start, send, props, rerender } = mount(0)
  const press = async () => act(async () => { fireEvent.pointerDown(button('按住说话'), { button: 0, pointerId: 4 }) })
  const release = async () => act(async () => { fireEvent.pointerUp(window, { pointerId: 4 }) })
  fireEvent.click(screen.getByRole('checkbox', { name: '松手即发' }))
  await press()
  await release()
  expect(start.mock.calls[0]![0].direct?.serviceId).toBe('local')
  expect(send).toHaveBeenCalledExactlyOnceWith(start.mock.calls[0]![0], '模拟录音', expect.any(Function))
  await press()
  const pets = props.pets.map(p => p.chat ? { ...p, chat: { ...p.chat, generation: 2, authorized: false } } : p)
  rerender(<ChatPanel {...props} pets={pets} />)
  await release()
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect((screen.getByRole('checkbox', { name: '松手即发' }) as HTMLInputElement).disabled).toBe(true)
})
