// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatPanel } from '../panels/chat/ChatPanel'
import type { ChatApi } from '../panels/chat/api'
import { defaults, petLabel } from '../profiles/model'
import type { Transcript, VoiceApi } from './api'
import { AddressSettings, useAddressPreferences } from './AddressEntry'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
})

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const toggle = () => fireEvent.click(screen.getByLabelText('全局语音点名'))
const input = (name: string) => screen.getByLabelText(name) as HTMLTextAreaElement
const write = (name: string, value: string) => fireEvent.change(input(name), { target: { value } })
const press = async (name = '按住点名') => act(async () => {
  fireEvent.pointerDown(button(name), { pointerId: 8, button: 0 })
})
const release = async () => act(async () => { fireEvent.pointerUp(window, { pointerId: 8 }) })
const record = async () => { await press(); await release() }

function WithSettings(props: React.ComponentProps<typeof ChatPanel>) {
  const addressPrefs = useAddressPreferences()
  return <><AddressSettings preferences={addressPrefs} /><ChatPanel {...props} addressPrefs={addressPrefs} /></>
}

function mount(transcript: Transcript, roster = defaults().pets) {
  const api = {
    send: vi.fn<ChatApi['send']>(async () => {}),
    cancel: vi.fn(async () => {}), reset: vi.fn(async () => {}),
  }
  const finish = vi.fn(async () => transcript)
  const start = vi.fn<VoiceApi['start']>(async () => ({ finish }))
  const pets = roster.map(p => ({ ...p, accountRef: 'private-' + p.id }))
  const props = {
    pets, voice: { start }, api, focus: { petId: pets[1]!.id, serial: 1 },
    enabled: { codex: true, antigravity: true }, onClose: vi.fn(),
  }
  return { ...render(<WithSettings {...props} />), api, props, start, finish }
}

it('uses the original tab only as a lease and submits exactly once after explicit review', async () => {
  const { api, start } = mount('小白，解释 TCP')
  expect(screen.queryByText('按住点名')).toBeNull()
  fireEvent.click(screen.getByLabelText('松手即发'))
  toggle()
  await record()
  expect(start.mock.calls[0]![0].petId).toBe('antigravity')
  expect(api.send).not.toHaveBeenCalled()
  expect(input('点名正文').value).toBe('解释 TCP')
  expect(screen.getByText('发给小白 · Codex')).toBeTruthy()
  fireEvent.keyDown(input('点名正文'), { key: 'Enter' })
  expect(api.send).not.toHaveBeenCalled()
  write('点名正文', '解释 TCP 和 UDP')
  await act(async () => { click('发送给小白') })
  expect(api.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    petId: 'codex', runtime: 'codex', accountRef: 'private-codex', generation: 1,
  }), '解释 TCP 和 UDP', expect.any(Function))
  expect(api.send.mock.calls[0]![0].requestId).not.toBe(start.mock.calls[0]![0].requestId)
  expect(JSON.stringify(localStorage)).not.toMatch(/private-|TCP|UDP/)
})

it('retains single-pet dictation and does not overwrite a pre-existing typed draft', async () => {
  const { api, finish } = mount('小白，单宠路径')
  toggle()
  await press('按住说话')
  await release()
  expect(input('写给星星').value).toBe('小白，单宠路径')
  finish.mockResolvedValueOnce('星星，测试')
  await record()
  await act(async () => { click('发送给星星') })
  expect(api.send).toHaveBeenCalledOnce()
  expect(input('写给星星').value).toBe('小白，单宠路径')
})

it('persists only the opt-in and aliases and requires an avatar for duplicate normalized names', async () => {
  localStorage.setItem('ai-fairy:voice-address:v2', JSON.stringify({
    enabled: false, aliases: { codex: 'ＦＯＸ', antigravity: 'fox' },
  }))
  const ui = mount('FOX，问候')
  toggle()
  expect(screen.queryByText('点名别名')).toBeNull()
  expect(screen.getByText(/重名需选择头像/)).toBeTruthy()
  ui.unmount()
  const { api } = mount('FOX，问候')
  await record()
  expect(screen.queryByLabelText('点名正文')).toBeNull()
  const choices = within(screen.getByRole('group', { name: '选择点名对象' }))
  fireEvent.click(choices.getByRole('button', { name: /星星/ }))
  expect(input('点名正文').value).toBe('问候')
  click('取消点名')
  expect(api.send).not.toHaveBeenCalled()
})

it.each([
  ['我问小白', undefined, '我问小白'],
  ['小白猫', undefined, '小白猫'],
  ['小白、星星，解释 TCP', undefined, '小白、星星，解释 TCP'],
  ['小白，解释', 'lowConfidence', '解释'],
  ['小白，解释', 'homophone', '解释'],
] as const)('asks before choosing %s (%s)', async (text, uncertain, expected) => {
  const { api } = mount({ text, uncertain })
  toggle()
  await record()
  expect(screen.queryByLabelText('点名正文')).toBeNull()
  const choices = within(screen.getByRole('group', { name: '选择点名对象' }))
  fireEvent.click(choices.getByRole('button', { name: /小白/ }))
  expect(input('点名正文').value).toBe(expected)
  expect(api.send).not.toHaveBeenCalled()
})

it('never submits silence, a salutation by itself or whitespace edits', async () => {
  const { finish, api } = mount('  ')
  toggle()
  await record()
  expect(screen.queryByLabelText('点名正文')).toBeNull()
  finish.mockResolvedValueOnce('小白，')
  await record()
  expect(input('点名正文').value).toBe('')
  write('点名正文', '    ')
  click('发送给小白')
  expect(api.send).not.toHaveBeenCalled()
})

it.each(['rename', 'binding', 'account', 'epoch', 'missing', 'disable', 'runtime'])(
  'revokes the pending draft on %s before it can be submitted', async reason => {
    const { props, rerender, api } = mount('小白，别发送')
    toggle()
    await record()
    const stale = button('发送给小白')
    if (reason === 'disable') toggle()
    else if (reason === 'epoch') rerender(<WithSettings {...props} epochs={{ codex: 2 }} />)
    else if (reason === 'runtime') rerender(<WithSettings {...props} enabled={{ antigravity: true }} />)
    else if (reason === 'missing') rerender(<WithSettings {...props} pets={props.pets.slice(1)} />)
    else {
      const patch = reason === 'rename' ? { name: '新名字' }
        : reason === 'binding' ? { generation: 2 } : { accountRef: 'changed' }
      const pets = props.pets.map(p => p.id === 'codex' ? { ...p, ...patch } : p)
      rerender(<WithSettings {...props} pets={pets} />)
    }
    expect(screen.queryByLabelText('点名正文')).toBeNull()
    fireEvent.click(stale)
    expect(api.send).not.toHaveBeenCalled()
  },
)

it('ignores a late transcript when a different pet becomes ambiguous during capture', async () => {
  const { api, finish, start, props, rerender } = mount('小白，测试')
  let complete!: () => void
  finish.mockImplementationOnce(() => new Promise(done => { complete = () => done('小白，迟到') }))
  toggle()
  await record()
  rerender(<WithSettings {...props} pets={props.pets.map(p => ({ ...p, name: '小白' }))} />)
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  await act(async () => complete())
  expect(screen.queryByLabelText('点名正文')).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
})

const twins = [4, 5].map(n => ({
  ...defaults().pets[0]!, name: '星星', aliases: ['小星'], id: 'pet-' + String(n).repeat(32),
}))

it('requires a specific owner for a shared alias and keeps the chosen draft across a reorder', async () => {
  const { api, props, rerender, start } = mount('小星，明天见', twins)
  const recipient = twins[0]!
  const label = petLabel(recipient, twins)
  toggle()
  await record()
  expect(start.mock.calls[0]![0].petId).toBe(twins[1]!.id)
  expect(screen.queryByLabelText('点名正文')).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
  const choices = within(screen.getByRole('group', { name: '选择点名对象' }))
  fireEvent.click(choices.getByText(label))
  expect(input('点名正文').value).toBe('明天见')
  write('点名正文', '明天再见')
  rerender(<WithSettings {...props} pets={[...props.pets].reverse()} />)
  expect(input('点名正文').value).toBe('明天再见')
  await act(async () => { click('发送给' + label) })
  expect(api.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    petId: recipient.id, runtime: 'codex', accountRef: 'private-' + recipient.id,
  }), '明天再见', expect.any(Function))
})

it('keeps disabled aliases but forgets deleted owners without changing the active pet aliases', () => {
  const key = 'ai-fairy:voice-address:v2'
  const [first, second] = twins.map(p => p.id) as [string, string]
  const aliases = { [first]: '甲', [second]: '乙' }
  localStorage.setItem(key, JSON.stringify({ enabled: true, aliases }))
  const { result, rerender } = renderHook((roster: typeof twins | undefined) => {
    return useAddressPreferences(roster)
  }, { initialProps: undefined as typeof twins | undefined })
  expect(result.current.settings.aliases).toEqual(aliases)
  rerender([{ ...twins[0]!, enabled: false }, twins[1]!])
  expect(result.current.settings.aliases).toEqual(aliases)
  rerender(twins.slice(1))
  expect(result.current.settings.aliases).toEqual({ [second]: '乙' })
  expect(JSON.parse(localStorage.getItem(key)!).aliases).toEqual({ [second]: '乙' })
})

it('keeps a one-time approval exclusive to the selected voice action', async () => {
  const { start, finish, rerender, props, api } = mount('小白，确认目标')
  start.mockImplementation(async (_request, _signal, _interrupt, waitForHold) => {
    await waitForHold!()
    return { finish }
  })
  rerender(<WithSettings {...props} voice={{ start, confirmHold: true }} />)
  toggle()
  await press('按住说话')
  await release()
  await press('按住点名')
  expect(finish).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Escape' })
  await record()
  expect(screen.getByText(/请在 30 秒内再次按住点名/)).toBeTruthy()
  expect(finish).not.toHaveBeenCalled()
  await record()
  expect(finish).toHaveBeenCalledOnce()
  expect(input('点名正文').value).toBe('确认目标')
  expect(api.send).not.toHaveBeenCalled()
})
