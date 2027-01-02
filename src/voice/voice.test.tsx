// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatPanel } from '../panels/chat/ChatPanel'
import type { ChatApi } from '../panels/chat/api'
import { defaults } from '../profiles/model'
import { Editor } from '../profiles/Editor'
import type { VoiceApi } from './api'
import { selectVoice, useSpeech, voiceKey } from './speech'
import { defaultTts, type TtsApi } from './tts'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount() {
  const api = {
    send: vi.fn<ChatApi['send']>(async (request, _, delta) => { delta(request.petId + '-answer') }),
    cancel: vi.fn(async () => {}), reset: vi.fn(async () => {}),
  }
  const finish = vi.fn(async () => '转写结果')
  const start = vi.fn<VoiceApi['start']>(async () => ({ finish }))
  const pets = defaults().pets.map(pet => ({ ...pet, voice: pet.id, accountRef: 'fixture-' + pet.id }))
  const props = {
    pets, api, enabled: { codex: true, antigravity: true }, voice: { start },
    focus: { petId: 'codex' as const, serial: 1 }, onRecording: vi.fn(), onClose: vi.fn(),
  }
  const ui = render(<ChatPanel {...props} />)
  return { ...ui, props, api, start, finish }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const draft = () => screen.getByRole('textbox') as HTMLTextAreaElement
const write = (value: string) => fireEvent.change(draft(), { target: { value } })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const down = async (pointerId = 1) => act(async () => {
  fireEvent.pointerDown(button('按住说话'), { button: 0, pointerId })
})
const up = async (pointerId = 1) => act(async () => { fireEvent.pointerUp(window, { pointerId }) })
const automatic = () => fireEvent.click(screen.getByRole('checkbox', { name: '松手即发' }))

it('owns one hold across tabs, ignores other releases and appends to the original draft once', async () => {
  const { start, finish, api, props } = mount()
  write('保留')
  await down()
  expect(props.onRecording).toHaveBeenCalledWith('codex')
  click(/星星/)
  expect(screen.getByText(/发给小白 · Codex/)).toBeTruthy()
  write('独立草稿')
  await down(2)
  await up(2)
  expect(start).toHaveBeenCalledOnce()
  expect(finish).not.toHaveBeenCalled()
  await up()
  await up()
  expect(finish).toHaveBeenCalledOnce()
  expect(props.onRecording).toHaveBeenLastCalledWith()
  expect(draft().value).toBe('独立草稿')
  click(/小白/)
  expect(draft().value).toBe('保留\n转写结果')
  expect(api.send).not.toHaveBeenCalled()
})

it('reuses the locked request on explicit immediate send, never the new active pet', async () => {
  const { api, start } = mount()
  automatic()
  await down()
  click(/星星/)
  await up()
  await up()
  expect(api.send).toHaveBeenCalledExactlyOnceWith(start.mock.calls[0]![0], '转写结果', expect.any(Function))
  expect(screen.getByRole('log').textContent).not.toContain('codex-answer')
  click(/小白/)
  expect(screen.getByRole('log').textContent).toContain('codex-answer')
})

it('retains text on re-edit, network loss, disconnect and silent input without auto-retry', async () => {
  const { api, finish } = mount()
  automatic()
  await down()
  write('同时编辑')
  await up()
  expect(draft().value).toBe('同时编辑\n转写结果')
  write('')
  await down()
  fireEvent(window, new Event('offline'))
  await up()
  expect(draft().value).toBe('转写结果')
  api.send.mockRejectedValueOnce('disconnected')
  await act(async () => { click('发送') })
  write('')
  await down()
  await up()
  expect(draft().value).toBe('转写结果')
  finish.mockResolvedValueOnce('  ')
  await down()
  await up()
  expect(screen.getByText(/没有听清/)).toBeTruthy()
  expect(api.send).toHaveBeenCalledOnce()
})

it('stops at 60 seconds with draft only, including when the hotkey is still held', async () => {
  vi.useFakeTimers()
  const { finish, api } = mount()
  automatic()
  await act(async () => { fireEvent.keyDown(button('按住说话'), { key: ' ' }) })
  await act(async () => vi.advanceTimersByTime(59_000))
  expect(screen.getByRole('timer').textContent).toContain('59 / 60')
  await act(async () => vi.advanceTimersByTime(1000))
  fireEvent.keyUp(window, { key: ' ' })
  expect(finish).toHaveBeenCalledOnce()
  expect(api.send).not.toHaveBeenCalled()
  expect(draft().value).toBe('转写结果')
  expect(screen.getByText(/60 秒上限/)).toBeTruthy()
})

it('checks permission and transcription deadlines even if the WebView did not run its timers', async () => {
  vi.useFakeTimers()
  const { start, finish, api } = mount()
  automatic()
  let authorize!: () => void
  start.mockImplementationOnce(() => new Promise(resolve => { authorize = () => resolve({ finish }) }))
  await down()
  vi.setSystemTime(Date.now() + 30_000)
  await act(async () => authorize())
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  await up()
  expect(finish).not.toHaveBeenCalled()
  let resolve!: (text: string) => void
  finish.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await down()
  await up()
  vi.setSystemTime(Date.now() + 60_000)
  await act(async () => resolve('迟到的文本'))
  expect(start.mock.calls[1]![1].aborted).toBe(true)
  expect(draft().value).toBe('')
  expect(api.send).not.toHaveBeenCalled()
})

it.each([60_000, -10_000])('keeps speech as a draft after a clock jump of %i ms', async jump => {
  vi.useFakeTimers()
  const { api } = mount()
  automatic()
  await down()
  vi.setSystemTime(Date.now() + jump)
  await up()
  expect(draft().value).toBe('转写结果')
  expect(api.send).not.toHaveBeenCalled()
})

it.each(['freeze', 'hidden without a visibility event'])('stops voice on %s', async event => {
  const { start, finish, api } = mount()
  automatic()
  await down()
  if (event === 'freeze') fireEvent(document, new Event('freeze'))
  else vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await up()
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  expect(finish).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('drops late permission after quick release and late transcription after session reset', async () => {
  const { api, start, finish } = mount()
  automatic()
  let authorize!: () => void
  start.mockImplementationOnce(() => new Promise(resolve => { authorize = () => resolve({ finish }) }))
  await down()
  await up()
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  await act(async () => authorize())
  expect(finish).not.toHaveBeenCalled()
  let resolve!: (text: string) => void
  finish.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await down()
  await up()
  await act(async () => { click('新建会话') })
  expect(start.mock.calls[1]![1].aborted).toBe(true)
  await act(async () => resolve('不应出现'))
  expect(draft().value).toBe('')
  expect(api.send).not.toHaveBeenCalled()
})

it.each(['escape', 'lost', 'denied', 'deviceChanged', 'blur', 'pagehide', 'hidden', 'pointercancel', 'close', 'epoch', 'rebind'])(
  'cancels %s without delivery and releases the same signal', async reason => {
    const { api, start, finish, rerender, props } = mount()
    automatic()
    await down()
    if (reason === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
    else if (reason === 'lost' || reason === 'denied' || reason === 'deviceChanged') act(() => start.mock.calls[0]![2](reason))
    else if (reason === 'epoch') rerender(<ChatPanel {...props} epochs={{ codex: 2 }} />)
    else if (reason === 'rebind') rerender(<ChatPanel {...props}
      pets={props.pets.map(pet => ({ ...pet, generation: 2, accountRef: 'changed' }))} />)
    else if (reason === 'close') rerender(<ChatPanel {...props} focus={undefined} />)
    else if (reason === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
    } else if (reason === 'pointercancel') fireEvent.pointerCancel(window, { pointerId: 1 })
    else fireEvent(window, new Event(reason))
    await up()
    expect(start.mock.calls[0]![1].aborted).toBe(true)
    expect(api.send).not.toHaveBeenCalled()
    expect(finish).not.toHaveBeenCalled()
  },
)

it('asks to record again after a queued device change and ignores a late result', async () => {
  const { api, start, finish } = mount()
  automatic()
  let resolve!: (text: string) => void
  finish.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await down()
  await up()
  act(() => start.mock.calls[0]![2]('deviceChanged'))
  await act(async () => resolve('迟到的结果'))
  expect(screen.getByText('音频设备发生变化，本次录音已取消，请重新录制。')).toBeTruthy()
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  expect(api.send).not.toHaveBeenCalled()
  expect(draft().value).toBe('')
})

it('keeps typing after an unknown device error and never renders the raw reason', async () => {
  const { api, start } = mount()
  start.mockRejectedValueOnce('SENSITIVE_DEVICE_INFO')
  await down()
  expect(document.body.textContent).not.toContain('SENSITIVE_DEVICE_INFO')
  write('键盘')
  await act(async () => { click('发送') })
  expect(api.send).toHaveBeenCalledOnce()
})

function systemVoices() {
  const voices = ['codex', 'antigravity', 'online'].map(name => ({
    voiceURI: name, name, localService: name !== 'online', lang: 'zh-CN', default: name === 'online',
  }))
  const speak = vi.fn<(utterance: SpeechSynthesisUtterance) => void>()
  const cancel = vi.fn()
  const synth = Object.assign(new EventTarget(), { speak, cancel, getVoices: () => voices })
  vi.stubGlobal('speechSynthesis', synth)
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  return { voices, speak, cancel, synth }
}

it('waits for local voices, prefers Chinese then local default, and keeps legacy keys', () => {
  const { voices, synth } = systemVoices()
  const chinese = { ...voices.shift()!, name: '旧名称', voiceURI: 'file://本机音色/' + '声'.repeat(60) }
  const localDefault = { ...voices.shift()!, lang: 'en-US', default: true }
  const pet = defaults().pets[0]!
  const { result } = renderHook(() => useSpeech(true))
  expect(result.current.available(pet)).toBe(false)
  voices.push({ ...localDefault, lang: 'fr', default: false }, localDefault)
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(result.current.available(pet)).toBe(true)
  expect(selectVoice(voices)).toBe(localDefault)
  expect(selectVoice(voices, 'online')).toBeUndefined()
  voices.push(chinese)
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(selectVoice(voices)).toBe(chinese)
  expect(selectVoice(voices, '', 'fr-FR')).toBe(voices[1])
  expect(voiceKey(chinese).length).toBeLessThanOrEqual(48)
  for (const voice of ['旧名称', voiceKey(chinese)]) expect(result.current.available({ ...pet, voice })).toBe(true)
  voices.pop()
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(result.current.available({ ...pet, voice: '旧名称' })).toBe(false)
  expect(result.current.options({ ...pet, voice: '旧名称' }).hint).toContain('重新选择')
})

it('applies each pet’s rate, pitch, language and volume on one local voice without synthesis requests', () => {
  const { speak } = systemVoices()
  const pets = defaults().pets.slice(0, 2).map((pet, i) => ({
    ...pet, tts: { speed: i ? 2 : 0.5, volume: i ? 30 : 0, language: 'zh-TW', pitch: i ? 0 : 1.4 },
  }))
  const api = { synthesize: vi.fn(), cancel: vi.fn(), status: vi.fn() } satisfies TtsApi
  const config = defaultTts()
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  const turn = { id: 'same', prompt: '问题', reply: '完整回复' }
  act(() => {
    for (const pet of pets) {
      result.current.read(pet, turn)
      result.current.read(pet, turn)
    }
  })
  expect(result.current.waiting).toBe(1)
  const first = speak.mock.calls[0]![0]
  expect(first).toMatchObject({ rate: 0.5, lang: 'zh-TW', pitch: 1.4, volume: 0, text: '完整回复' })
  const stale = first.onend!
  act(() => first.onerror!(new Event('error') as SpeechSynthesisErrorEvent))
  const second = speak.mock.calls[1]![0]
  expect(second.voice).toBe(first.voice)
  expect(second).toMatchObject({ rate: 2, pitch: 0, volume: 0.3 })
  act(() => stale.call(first, new Event('end') as SpeechSynthesisEvent))
  expect(result.current.name).toBe(pets[1]!.name)
  act(() => second.onend!(new Event('end') as SpeechSynthesisEvent))
  expect(result.current.phase).toBe('idle')
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('queues only local voices by reply owner, stops before recording and ignores a late end', async () => {
  const { speak, cancel } = systemVoices()
  const { start } = mount()
  for (const name of [/小白/, /星星/]) {
    click(name)
    write('测试')
    await act(async () => { click('发送') })
    click('朗读')
  }
  expect(speak).toHaveBeenCalledOnce()
  const first = speak.mock.calls[0]![0]
  expect(first.voice?.voiceURI).toBe('codex')
  act(() => first.onend!(new Event('end') as SpeechSynthesisEvent))
  expect(speak).toHaveBeenCalledTimes(2)
  const second = speak.mock.calls[1]![0]
  expect(second.voice?.voiceURI).toBe('antigravity')
  click(/小白/)
  click('朗读')
  await down()
  expect(cancel).toHaveBeenCalledBefore(start)
  act(() => second.onend!(new Event('end') as SpeechSynthesisEvent))
  expect(speak).toHaveBeenCalledTimes(2)
  await up()
  click('朗读')
  click('停止朗读')
  expect(cancel).toHaveBeenCalledTimes(2)
})

it('refreshes offline choices on voiceschanged and keeps the profile preference', async () => {
  const { voices, synth } = systemVoices()
  const save = vi.fn(async () => {})
  const pet = defaults().pets[0]!
  render(<Editor original={pet} persistent={false} onSave={save} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('tab', { name: '对话设置' }))
  expect(screen.queryByText(/online/)).toBeNull()
  voices.shift()
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(screen.queryByText('codex · zh-CN')).toBeNull()
  fireEvent.change(screen.getByLabelText('离线朗读音色'), { target: { value: 'antigravity' } })
  await act(async () => { click('保存') })
  expect(save).toHaveBeenCalledWith(pet, { voice: 'antigravity' })
})

it.each([true, false])('rechecks queued replies after simultaneous account resets (both=%s)', async both => {
  const { speak, cancel } = systemVoices()
  const { props, rerender } = mount()
  for (const name of [/小白/, /星星/]) {
    click(name)
    write('测试')
    await act(async () => { click('发送') })
    click('朗读')
  }
  expect(speak).toHaveBeenCalledOnce()
  const epochs = both ? { codex: 2, antigravity: 2 } : { codex: 2 }
  rerender(<ChatPanel {...props} epochs={epochs} />)
  await act(async () => {})
  expect(cancel).toHaveBeenCalledOnce()
  expect(speak).toHaveBeenCalledTimes(both ? 1 : 2)
  if (!both) expect(speak.mock.calls[1]![0].voice?.voiceURI).toBe('antigravity')
})

it.each(['pagehide', 'freeze', 'removed voice'])('retires queued speech on %s without using a fallback voice', async reason => {
  const { speak, cancel, voices } = systemVoices()
  mount()
  for (const name of [/小白/, /星星/]) {
    click(name)
    write('本地朗读')
    await act(async () => { click('发送') })
    click('朗读')
  }
  expect(speak).toHaveBeenCalledOnce()
  const current = speak.mock.calls[0]![0]
  if (reason === 'removed voice') voices.splice(1, 1)
  else fireEvent(reason === 'freeze' ? document : window, new Event(reason))
  act(() => current.onend!(new Event('end') as SpeechSynthesisEvent))
  expect(speak).toHaveBeenCalledOnce()
  if (reason === 'removed voice') expect(screen.getByText(/本地朗读不可用/)).toBeTruthy()
  else expect(cancel).toHaveBeenCalledOnce()
  expect(screen.queryByText('停止朗读')).toBeNull()
})

it('uses keyboard input when the offline component is absent after a restart', async () => {
  const { start, api } = mount()
  start.mockRejectedValueOnce('notInstalled')
  await down()
  expect(screen.getByText(/请先在精灵小屋安装/)).toBeTruthy()
  await up()
  write('仍可文字聊天')
  await act(async () => { click('发送') })
  expect(start).toHaveBeenCalledOnce()
  expect(api.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({petId:'codex'}), '仍可文字聊天', expect.any(Function))
})

it('removing the selected third pet drops its queued reply without stopping the first pet', async () => {
  const { speak, cancel } = systemVoices()
  const { props, rerender } = mount()
  const third = { ...props.pets[0]!, id: 'dsh' as const, runtime: 'dsh' as const, dshEnabled: true, name: '小鲸' }
  rerender(<ChatPanel {...props} pets={[...props.pets.slice(0, 2), third]} enabled={{ ...props.enabled, dsh: true }} />)
  for (const name of [/小白/, /小鲸/]) {
    click(name)
    write('朗读')
    await act(async () => { click('发送') })
    click('朗读')
  }
  rerender(<ChatPanel {...props} />)
  expect(screen.queryByRole('log')).toBeNull()
  expect(props.onClose).toHaveBeenCalledOnce()
  rerender(<ChatPanel {...props} focus={{ petId: 'codex', serial: 2 }} />)
  expect(screen.getByRole('log', { name: '小白的聊天记录' })).toBeTruthy()
  expect(cancel).not.toHaveBeenCalled()
  act(() => speak.mock.calls[0]![0].onend!(new Event('end') as SpeechSynthesisEvent))
  expect(speak).toHaveBeenCalledOnce()
})

it('keeps a draft when the sample cap arrives between release and the final acknowledgement', async () => {
  const { api, start, finish } = mount()
  automatic()
  await down()
  finish.mockImplementationOnce(async () => {
    start.mock.calls[0]![2]('limit')
    return '最后一块'
  })
  await up()
  expect(finish).toHaveBeenCalledOnce()
  expect(api.send).not.toHaveBeenCalled()
  expect(draft().value).toBe('最后一块')
})

it('requires a fresh hold on the approved conversation after the native dialog', async () => {
  const { start, finish, props, rerender } = mount()
  const opened = vi.fn()
  start.mockImplementation(async (_request, _signal, _interrupt, waitForHold) => {
    await waitForHold!()
    opened()
    return { finish }
  })
  rerender(<ChatPanel {...props} voice={{ start, confirmHold: true }} />)
  await down()
  await up()
  expect(screen.getByRole('status', { name: /请在 30 秒内再次按住说话/ })).toBeTruthy()
  expect(opened).not.toHaveBeenCalled()
  await down()
  expect(opened).toHaveBeenCalledOnce()
  await up()
  expect(finish).toHaveBeenCalledOnce()
  expect(draft().value).toBe('转写结果')
  await down()
  await up()
  expect(opened).toHaveBeenCalledOnce()
  click(/星星/)
  expect(start.mock.calls[1]![1].aborted).toBe(true)
  await down()
  await up()
  expect(opened).toHaveBeenCalledOnce()
})

it('expires or cancels unused microphone consent without delivering audio', async () => {
  vi.useFakeTimers()
  const { start, finish, props, rerender } = mount()
  start.mockImplementation(async (_request, _signal, _interrupt, waitForHold) => {
    await waitForHold!()
    return { finish }
  })
  rerender(<ChatPanel {...props} voice={{ start, confirmHold: true }} />)
  await down()
  await up()
  await act(async () => { vi.advanceTimersByTime(30_001) })
  expect(start.mock.calls[0]![1].aborted).toBe(true)
  expect(screen.getByText(/超时/)).toBeTruthy()
  await down()
  await up()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(start.mock.calls[1]![1].aborted).toBe(true)
  expect(finish).not.toHaveBeenCalled()
})

it('keeps focus loss exclusive to the native prompt and cancels on a later blur', async () => {
  const { start, finish, props, rerender } = mount()
  let approve!: () => void
  start.mockImplementation(async (_request, _signal, _interrupt, waitForHold) => {
    await new Promise<void>(resolve => { approve = resolve })
    await waitForHold!()
    return { finish }
  })
  rerender(<ChatPanel {...props} voice={{ start, confirmHold: true }} />)
  await down()
  fireEvent.blur(window)
  await up()
  const signal = start.mock.calls[0]![1]
  expect(signal.aborted).toBe(false)
  await act(async () => approve())
  fireEvent.blur(window)
  expect(signal.aborted).toBe(true)
  expect(finish).not.toHaveBeenCalled()
})
