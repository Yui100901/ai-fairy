// @vitest-environment jsdom
import { replyStream } from '../panels/chat/directions'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults, type Profile } from '../profiles/model'
import { useWindowLines } from '../pet/lines'
import { useSingleScene } from '../runtime/presenter'
import type { NativeScene } from '../runtime/nativeScene'
import type { Line } from '../studio/model'
import { ChatPanel } from '../panels/chat/ChatPanel'
import type { ChatApi } from '../panels/chat/api'
import type { VoiceApi } from './api'
import { useSpeech, type Speech } from './speech'
import { TtsSettings } from './settings'
import { defaultTts, initialService, type TtsApi } from './tts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const turn = { id: 'same-id', session: 0, prompt: '问题', reply: '这次的回复' }
const remote = { ...initialService('http'), serviceId: 'server', revision: 3, enabled: true,
  url: 'https://voice.example/speak' }
const config = defaultTts()
config.services.push(remote)
const [localPet, remotePet] = defaults().pets.slice(0, 2) as [Profile, Profile]
remotePet.tts = { serviceId: 'server', volume: 20 }
remotePet.accountRef = 'private-ref'
const pets = [localPet, remotePet]
const preview = { text: '只用于试听', config, pet: remotePet, change: { confirmed: true, serviceId: 'server' } }

function audio() {
  const speak = vi.fn<(utterance: SpeechSynthesisUtterance) => void>()
  const cancel = vi.fn()
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [
    { name: '本机', voiceURI: 'local', lang: 'zh', localService: true },
  ] })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  const decode = vi.fn(async (_data: ArrayBuffer) => ({ duration: 0.1 }))
  const contexts: Player[] = []
  class Player {
    constructor() { contexts.push(this) }
    state = 'running'
    decodeAudioData = decode
    source = { start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), connect: vi.fn(), onended: null as (() => void) | null }
    gain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }
    createGain() { return this.gain }
    createBufferSource() { return this.source }
    close = vi.fn(async () => {})
  }
  vi.stubGlobal('AudioContext', Player)
  const api = {
    synthesize: vi.fn<TtsApi['synthesize']>(async () => new ArrayBuffer(32)),
    cancel: vi.fn(async () => {}),
    status: vi.fn(async () => ({})),
  }
  return { api, contexts, speak, cancel, decode }
}

it('runs local → HTTP → local in order, deduplicates only pending turns and releases each player', async () => {
  const { api, contexts, speak } = audio()
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  act(() => {
    result.current.read(localPet, turn)
    result.current.read(remotePet, turn)
    result.current.read(remotePet, turn)
    result.current.read(localPet, { ...turn, session: 1 })
  })
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(result.current.waiting).toBe(2)
  await act(async () => speak.mock.calls[0]![0].onend!(new Event('end') as SpeechSynthesisEvent))
  expect(api.synthesize).toHaveBeenCalledExactlyOnceWith({
    text: turn.reply, params: expect.objectContaining({ volume: 20 }), requestId: expect.any(String),
    serviceId: 'server', revision: 3, petId: 'antigravity', generation: 1, chatVersions: [1, 0, 0],
  })
  const player = contexts[0]!
  expect(player.gain.gain.value).toBe(0.2)
  expect(player.source.start).toHaveBeenCalledOnce()
  expect(result.current.name).toBe(remotePet.name)
  const end = player.source.onended!
  act(() => end())
  expect(player.source.onended).toBeNull()
  expect(player.source.disconnect).toHaveBeenCalledOnce()
  expect(player.gain.disconnect).toHaveBeenCalledOnce()
  expect(player.close).toHaveBeenCalledOnce()
  expect(speak).toHaveBeenCalledTimes(2)
  act(() => {
    result.current.stop()
    result.current.read(remotePet, turn)
    end()
  })
  expect(result.current.phase).toBe('synthesizing')
  await act(async () => {})
  expect(api.synthesize).toHaveBeenCalledTimes(2)
  expect(api.synthesize.mock.calls[0]![0].requestId).not.toBe(api.synthesize.mock.calls[1]![0].requestId)
  expect(result.current.phase).toBe('playing')
})

it('requires preview confirmation, keeps drafts isolated, and applies server volume only once', async () => {
  const { api, contexts, speak } = audio()
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  const draft = structuredClone(preview)
  draft.config.services[1]!.template = '{"phrase":"{{text}}","loudness":"{{volume}}"}'
  act(() => {
    result.current.preview({ ...draft, change: undefined })
    result.current.preview({ ...draft, text: '🌿'.repeat(201) })
    result.current.read(remotePet, { ...turn, reply: '字'.repeat(8001) })
  })
  expect(api.synthesize).not.toHaveBeenCalled()
  act(() => {
    result.current.read(localPet, turn)
    result.current.preview(draft)
    result.current.read(remotePet, turn)
    draft.config.services[1]!.url = 'https://other.example'
  })
  expect(result.current.previewPhase).toBe('queued')
  await act(async () => speak.mock.calls[0]![0].onend!(new Event('end') as SpeechSynthesisEvent))
  const first = api.synthesize.mock.calls[0]![0]
  expect(first).toMatchObject({ text: preview.text, preview: { change: preview.change, preferences: remotePet.tts } })
  expect(first.preview!.config.services[1]!.url).toBe(remote.url)
  expect(JSON.stringify(first)).not.toMatch(/private-ref|这次的回复|问题/)
  expect(contexts[0]!.gain.gain.value).toBe(1)
  expect(result.current.previewPhase).toBe('playing')
  await act(async () => result.current.stopPreview())
  expect(contexts[0]!.source.stop).toHaveBeenCalledOnce()
  expect(result.current.previewing).toBe(false)
  expect(api.synthesize.mock.calls[1]![0].text).toBe(turn.reply)
  expect(contexts[1]!.gain.gain.value).toBe(0.2)
})

it.each(['endpoint', 'binding', 'preference', 'service', 'mute'])('discards stale queued text on %s change', item => {
  const { api, speak, cancel } = audio()
  const props = { enabled: true, config, pets }
  const { result, rerender } = renderHook(p => useSpeech(p.enabled, p.config, p.pets, api), { initialProps: props })
  act(() => {
    result.current.read(localPet, turn)
    result.current.read(remotePet, turn)
  })
  const changed = structuredClone(props)
  if (item === 'endpoint') changed.config.services[1]!.url = 'https://other.example'
  if (item === 'binding') changed.pets[1]!.generation++
  if (item === 'preference') changed.pets[1]!.tts!.volume = 50
  if (item === 'service') changed.config.services[1]!.enabled = false
  if (item === 'mute') changed.enabled = false
  rerender(changed)
  rerender(props)
  act(() => speak.mock.calls[0]![0].onend!(new Event('end') as SpeechSynthesisEvent))
  expect(cancel).toHaveBeenCalledTimes(item === 'mute' ? 1 : 0)
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(result.current.phase).toBe('idle')
})

it('cancels pending requests on owner change and skips stale decodes after a service edit', async () => {
  const { api, contexts, decode, speak } = audio()
  const props = { config, pets }
  const { result, rerender } = renderHook(p => useSpeech(true, p.config, p.pets, api), { initialProps: props })
  let late!: (value: ArrayBuffer) => void
  api.synthesize.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  act(() => {
    result.current.read(remotePet, turn)
    result.current.read(localPet, turn)
  })
  rerender({ config, pets: [localPet] })
  await act(async () => late(new ArrayBuffer(10)))
  expect(speak).toHaveBeenCalledOnce()
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(api.synthesize.mock.calls[0]![0].requestId)
  expect(decode).not.toHaveBeenCalled()
  rerender(props)
  let decoded!: (audio: { duration: number }) => void
  decode.mockImplementationOnce(() => new Promise(resolve => { decoded = resolve }))
  await act(async () => {
    result.current.stop()
    result.current.read(remotePet, turn)
  })
  const changed = structuredClone(props)
  changed.config.services[1]!.revision++
  rerender(changed)
  await act(async () => decoded({ duration: 0.1 }))
  expect(contexts[1]!.source.start).not.toHaveBeenCalled()
  expect(contexts[1]!.close).toHaveBeenCalledOnce()
  expect(api.synthesize).toHaveBeenCalledTimes(2)
})

it.each(['ttsAuth', 'ttsRateLimit', 'not-safe-to-display', 'decode'])('keeps the next reply after %s', async reason => {
  const { api, contexts, decode, speak } = audio()
  if (reason === 'decode') decode.mockRejectedValueOnce(new Error('private'))
  else api.synthesize.mockRejectedValueOnce(reason)
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  await act(async () => {
    result.current.read(remotePet, turn)
    result.current.read(localPet, turn)
  })
  expect(result.current.chatError(remotePet.id)).toMatch(/认证失败|已限流|合成失败|无法解码/)
  expect(result.current.chatError(localPet.id)).toBe('')
  expect(result.current.previewError).toBe('')
  expect(result.current.chatError(remotePet.id)).not.toMatch(/private|not-safe-to-display/)
  expect(contexts[0]!.close).toHaveBeenCalledOnce()
  expect(api.cancel).not.toHaveBeenCalled()
  expect(api.synthesize).toHaveBeenCalledOnce()
  expect(speak).toHaveBeenCalledOnce()
})

it('keeps a failed read with its original even when a namesake has reading switched off', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const { api } = audio()
  api.synthesize.mockRejectedValueOnce('ttsAuth')
  const chat: ChatApi = {
    async send(_, _text, delta) { delta(turn.reply) },
    async reset() {}, async cancel() {},
  }
  const other = { ...localPet, name: remotePet.name, appearance: remotePet.appearance, tts: { disabled: true } }
  function Cabin({ pet, roster }: { pet: Profile; roster: Profile[] }) {
    const speech = useSpeech(true, config, roster, api)
    return <ChatPanel api={chat} pets={roster} speech={speech} enabled={{ codex: true, antigravity: true }}
      onClose={vi.fn()} focus={{ petId: pet.id, serial: 1 }} />
  }
  async function send() {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: turn.prompt } })
    await act(async () => { fireEvent.click(screen.getByText('发送')) })
  }
  const roster = [other, remotePet]
  const { rerender } = render(<Cabin roster={roster} pet={other} />)
  await send()
  expect(screen.getByText('已关闭本只精灵的朗读')).toBeTruthy()
  rerender(<Cabin roster={roster} pet={remotePet} />)
  await send()
  await act(async () => { fireEvent.click(screen.getByText('朗读')) })
  expect(screen.getByText(/语音认证失败/)).toBeTruthy()
  rerender(<Cabin roster={[remotePet, other]} pet={other} />)
  expect(screen.queryByText(/语音认证失败/)).toBeNull()
  expect(screen.getByText('已关闭本只精灵的朗读')).toBeTruthy()
  expect(screen.queryByText('朗读')).toBeNull()
  rerender(<Cabin roster={roster} pet={remotePet} />)
  expect(screen.getByText(/语音认证失败/)).toBeTruthy()
  const muted = { ...remotePet, tts: { disabled: true } }
  rerender(<Cabin roster={[other, muted]} pet={muted} />)
  expect(screen.queryByText(/语音认证失败/)).toBeNull()
  expect(screen.getByText('已关闭本只精灵的朗读')).toBeTruthy()
  rerender(<Cabin roster={roster} pet={remotePet} />)
  expect(screen.queryByText(/语音认证失败/)).toBeNull()
  expect(api.synthesize).toHaveBeenCalledOnce()
})

it('keeps failed replies and auditions independent through retry, cancellation and reordering', async () => {
  const { api } = audio()
  const twin = { ...remotePet, id: localPet.id }
  const { result, rerender } = renderHook((roster: Profile[]) => useSpeech(true, config, roster, api),
    { initialProps: [remotePet, twin] })
  api.synthesize.mockRejectedValueOnce('ttsAuth').mockRejectedValueOnce('ttsRateLimit').mockRejectedValueOnce('ttsAudio')
  await act(async () => {
    result.current.read(remotePet, turn)
    result.current.read(twin, turn)
    result.current.preview(preview)
  })
  rerender([twin, remotePet])
  expect(result.current.chatError(remotePet.id)).toContain('认证失败')
  expect(result.current.chatError(twin.id)).toContain('限流')
  expect(result.current.previewError).toContain('无法解码')
  await act(async () => result.current.read(remotePet, turn))
  expect(result.current.chatError(remotePet.id)).toBe('')
  expect(result.current.chatError(twin.id)).toContain('限流')
  expect(result.current.previewError).toContain('无法解码')
  act(() => result.current.stopPreview())
  expect(result.current.previewError).toBe('')
  expect(result.current.chatError(twin.id)).toContain('限流')
  act(() => result.current.stopChat(twin.id))
  expect(result.current.chatError(twin.id)).toBe('')
  expect(result.current.speaking).toBe(remotePet.id)
  expect(api.synthesize).toHaveBeenCalledTimes(4)
})

it.each(['revision', 'revoke', 'delete', 'cancel'])('drops old failure callbacks after %s', async change => {
  const { api, decode } = audio()
  const owner = { ...remotePet, chat: { mode: 'inherit' as const, serviceId: null, generation: 2,
    model: null, authorized: true, personaRevision: 4, memoryRevision: 2 } }
  const initial = { settings: config, roster: [owner, localPet] }
  const { result, rerender } = renderHook(({ settings, roster }) => useSpeech(true, settings, roster, api),
    { initialProps: initial })
  const invalidate = () => {
    if (change === 'cancel') return act(() => result.current.stopChat(owner.id))
    const changed = structuredClone(initial)
    if (change === 'revision') changed.settings.services[1]!.revision++
    if (change === 'revoke') changed.roster[0] = { ...owner, chat: { ...owner.chat, authorized: false } }
    if (change === 'delete') changed.roster.shift()
    rerender(changed)
  }
  api.synthesize.mockRejectedValueOnce('ttsAuth')
  await act(async () => result.current.read(owner, turn))
  rerender({ settings: { ...config, revision: config.revision + 1 }, roster: initial.roster })
  expect(result.current.chatError(owner.id)).toContain('认证失败')
  invalidate()
  rerender(initial)
  expect(result.current.chatError(owner.id)).toBe('')
  let reject!: (message: string) => void
  api.synthesize.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  act(() => result.current.read(owner, turn))
  invalidate()
  rerender(initial)
  await act(async () => reject('ttsRateLimit'))
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(api.synthesize.mock.calls[1]![0].requestId)
  expect(result.current.chatError(owner.id)).toBe('')
  expect(result.current.chatError(localPet.id)).toBe('')
  expect(decode).not.toHaveBeenCalled()
  expect(JSON.stringify(result.current)).not.toMatch(/private-ref|voice\.example|这次的回复/)
})

it('times out a stuck synthesis and never retries it', async () => {
  vi.useFakeTimers()
  const { api, speak } = audio()
  api.synthesize.mockImplementationOnce(() => new Promise(() => {}))
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  act(() => {
    result.current.read(remotePet, turn)
    result.current.read(localPet, turn)
    vi.advanceTimersByTime(90_000)
  })
  expect(result.current.chatError(remotePet.id)).toContain('超时')
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(api.synthesize).toHaveBeenCalledOnce()
  expect(speak).toHaveBeenCalledOnce()
})

it.each(['queued', 'synthesizing', 'playing'])('interrupts %s speech before permission and recovers after denial', async phase => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const { api, cancel, decode, contexts } = audio()
  let finishRequest: ((value: ArrayBuffer) => void) | undefined
  if (phase === 'synthesizing') {
    api.synthesize.mockImplementationOnce(() => new Promise(resolve => { finishRequest = resolve }))
  }
  const chat: ChatApi = {
    async send(_, _text, delta) { delta(turn.reply) },
    async reset() {}, async cancel() {},
  }
  let deny!: (reason: string) => void
  const start = vi.fn<VoiceApi['start']>(async () => ({ finish: async () => '转写' }))
    .mockImplementationOnce(() => new Promise((_, reject) => { deny = reject }))
  const voice = { start }
  let speech!: Speech
  function Cabin({ open = true }) {
    speech = useSpeech(true, config, pets, api)
    return <ChatPanel api={chat} pets={pets} speech={speech} enabled={{ antigravity: true }}
      voice={voice} onClose={vi.fn()} focus={open ? { petId: remotePet.id, serial: 1 } : undefined} />
  }
  const { rerender } = render(<Cabin />)
  const button = (name: string) => screen.getByRole('button', { name })
  const press = () => fireEvent.pointerDown(button('按住说话'), { pointerId: 1, button: 0 })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: turn.prompt } })
  await act(async () => { fireEvent.click(button('发送')) })
  expect(screen.getByText(/voice\.example/)).toBeTruthy()
  expect(api.synthesize).not.toHaveBeenCalled()
  if (phase === 'queued') act(() => speech.preview({ config, text: '本地试听' }))
  await act(async () => { fireEvent.click(button('朗读')) })
  act(() => speech.preview(preview))
  expect(speech.waiting).toBe(phase === 'queued' ? 2 : 1)
  const late = contexts[0]?.source.onended
  press()
  expect(speech.phase).toBe('idle')
  expect(speech.previewing).toBe(false)
  if (phase === 'queued') expect(cancel).toHaveBeenCalledBefore(start)
  if (phase === 'synthesizing') expect(api.cancel).toHaveBeenCalledBefore(start)
  if (phase === 'playing') expect(contexts[0]!.source.stop).toHaveBeenCalledBefore(start)
  expect(screen.queryByRole('button', { name: '朗读' })).toBeNull()
  await act(async () => {
    speech.preview(preview)
    speech.read(remotePet, turn)
    finishRequest?.(new ArrayBuffer(24))
    deny('denied')
  })
  expect(screen.getByText(/权限被拒绝/)).toBeTruthy()
  expect(api.synthesize).toHaveBeenCalledTimes(phase === 'queued' ? 0 : 1)
  expect(decode).toHaveBeenCalledTimes(phase === 'playing' ? 1 : 0)
  await act(async () => { press() })
  await act(async () => { fireEvent.pointerUp(window, { pointerId: 1 }) })
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('转写')
  await act(async () => { fireEvent.click(button('朗读')) })
  act(() => late?.())
  expect(speech.phase).toBe('playing')
  rerender(<Cabin open={false} />)
  expect(speech.phase).toBe('idle')
  await act(async () => speech.preview(preview))
  expect(speech.previewPhase).toBe('playing')
  expect(contexts.at(-1)!.source.stop).not.toHaveBeenCalled()
})

it.each([
  ['queued', 'closing'], ['playing', 'closing'], ['queued', 'covering'], ['playing', 'covering'],
])('cancels only the %s audition when %s speech settings', async (phase, action) => {
  const { api, contexts, speak, cancel } = audio()
  let speech!: Speech
  function Cabin({ visible = true }) {
    speech = useSpeech(true, config, pets, api)
    return <TtsSettings config={config} pets={pets} api={api} speech={speech} readOnly={false}
      visible={visible} save={async () => {}} />
  }
  const { rerender } = render(<Cabin />)
  fireEvent.click(screen.getByText('语音服务'))
  fireEvent.click(await screen.findByText('全局朗读'))
  const read = async () => act(async () => speech.read(remotePet, turn))
  if (phase === 'queued') await read()
  fireEvent.click(screen.getByRole('button', { name: '试听' }))
  expect(speech.previewPhase).toBe(phase)
  if (phase === 'playing') await read()
  if (action === 'closing') fireEvent.click(screen.getByText('语音服务'))
  else rerender(<Cabin visible={false} />)
  await waitFor(() => {
    expect(speech.previewPhase).toBe('idle')
    expect(speech.phase).toBe('playing')
  })
  expect(cancel).toHaveBeenCalledTimes(phase === 'playing' ? 1 : 0)
  if (action === 'covering') rerender(<Cabin />)
  expect(speech.name).toBe(remotePet.name)
  expect(api.synthesize).toHaveBeenCalledOnce()
  expect(contexts[0]!.source.stop).not.toHaveBeenCalled()
  act(() => contexts[0]!.source.onended!())
  expect(speech.phase).toBe('idle')
  expect(speak).toHaveBeenCalledTimes(phase === 'playing' ? 1 : 0)
})

const libraryId = 'lib-studio'
const grant = { libraryId, serviceId: 'server', revision: remote.revision }
const sentence: Line = {
  id: 'hello', scene: 'summon', text: '我来啦！', priority: 0, weight: 1, cooldown: 0,
  voice: 'preferTts', audio: 'installed-token',
}

it('speaks a confirmed inline phrase through the saved system voice only', () => {
  const { api, speak, contexts } = audio()
  const saved: Profile = { ...localPet, tts: { serviceId: 'system', speed: 1.2, volume: 25 }, grant }
  const { result } = renderHook(() => useSpeech(true, config, [saved], api))
  const report = vi.fn()
  const item: Line = { ...sentence, scene: 'head', voice: 'tts', text: '🌱'.repeat(140),
    get audio(): string { throw Error('inline phrases have no audio source') } }
  act(() => result.current.line(saved, undefined, item, undefined, Date.now() + 1000,
    { mode: 'relative', speed: 1.1, pitch: 1.15, report }))
  expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: item.text, voice: expect.objectContaining({ localService: true }), rate: 1.2, pitch: 1.15, volume: .25,
  }))
  const utterance = speak.mock.calls[0]![0]
  act(() => utterance.onstart!({} as SpeechSynthesisEvent))
  expect(result.current.phase).toBe('playing')
  act(() => utterance.onend!({} as SpeechSynthesisEvent))
  expect(result.current.phase).toBe('idle')
  expect(report).toHaveBeenCalledExactlyOnceWith('voice-system', expect.objectContaining({ adjusted: 1 }))
  expect(JSON.stringify(report.mock.calls)).not.toContain(item.text)
  expect(contexts).toHaveLength(0)
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('cannot borrow a library grant or a file for inline text, even with an existing line id', async () => {
  const { api, speak, contexts } = audio()
  const authorized: Profile = { ...remotePet, grant: { ...grant, expressive: true } }
  const { result } = renderHook(() => useSpeech(true, config, [authorized], api))
  const load = vi.fn(async () => new ArrayBuffer(32))
  for (const voice of ['audio', 'preferAudio', 'tts', 'preferTts'] as const) {
    await act(async () => result.current.line(authorized, undefined, { ...sentence, voice }, load))
  }
  expect(load).not.toHaveBeenCalled()
  expect(contexts).toHaveLength(0)
  expect(speak).not.toHaveBeenCalled()
  expect(api.synthesize).not.toHaveBeenCalled()
  await act(async () => result.current.line(authorized, libraryId, sentence, load))
  expect(api.synthesize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ line: { libraryId, id: sentence.id } }))
})

it.each(['muted', 'disabled', 'silent', 'zero', 'audio', 'off', 'expired', 'stale', 'removed',
  'no profile', 'wrong scope', 'offline voice missing', 'revoked', 'service disabled', 'inherited remote'] as const)(
  'keeps inline feedback text-only without a compatible saved voice (%s)', async why => {
    const { api, speak, contexts } = audio()
    const load = vi.fn(async () => new ArrayBuffer(24))
    const settings = structuredClone(config)
    if (why === 'service disabled') settings.services[0]!.enabled = false
    if (why === 'inherited remote') settings.global.serviceId = remote.serviceId
    if (why === 'offline voice missing') vi.stubGlobal('speechSynthesis', { speak, getVoices: () => [
      { name: '云端', voiceURI: 'remote', lang: 'zh', localService: false },
    ] })
    const saved: Profile = { ...localPet, enabled: why !== 'removed', grant,
      dialogue: { idleSeconds: 0, voice: why === 'silent' ? 'silent' : why === 'audio' ? 'audio' : 'line' },
      tts: { disabled: why === 'disabled', volume: why === 'zero' ? 0 : 75,
        ...(why === 'wrong scope' && { voice: 'old', scope: '["another",""]' }) } }
    const { result } = renderHook(() => useSpeech(why !== 'muted', settings,
      why === 'no profile' ? undefined : [saved], api, why !== 'revoked'))
    const pet = why === 'stale' ? { ...saved, revision: saved.revision + 1 } : saved
    await act(async () => result.current.line(pet, undefined, sentence, load,
      why === 'expired' ? Date.now() : Infinity, { mode: why === 'off' ? 'off' : 'follow' }))
    expect(result.current.phase).toBe('idle')
    expect(load).not.toHaveBeenCalled()
    expect(contexts).toHaveLength(0)
    expect(speak).not.toHaveBeenCalled()
    expect(api.synthesize).not.toHaveBeenCalled()
  })

it('rejects invalid inline text, and never replays after takeover, expiry or withdrawal', () => {
  vi.useFakeTimers()
  const { api, speak, cancel } = audio()
  const { result, rerender } = renderHook((synthesis: boolean) => useSpeech(true, config, pets, api, synthesis),
    { initialProps: true })
  const play = (item = sentence) => result.current.line(localPet, undefined, item, undefined, Date.now() + 300)
  act(() => {
    for (const text of ['', '  ', ' 你好', '两\n句', '🌱'.repeat(141)]) play({ ...sentence, text })
    for (const voice of ['silent', 'audio'] as const) play({ ...sentence, voice })
  })
  expect(speak).not.toHaveBeenCalled()
  act(() => { play(); play() })
  const utterance = speak.mock.calls[0]![0]
  const late = utterance.onstart!
  rerender(false)
  rerender(true)
  act(() => {
    late.call(utterance, {} as SpeechSynthesisEvent)
    play()
    vi.advanceTimersByTime(301)
    play()
    const resume = result.current.interrupt()
    play()
    resume()
    vi.advanceTimersByTime(1000)
  })
  expect(cancel).toHaveBeenCalledTimes(3)
  expect(speak).toHaveBeenCalledTimes(3)
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(result.current).toMatchObject({ phase: 'idle', waiting: 0, previewError: '' })
  expect(result.current.chatError(localPet.id)).toBe('')
})

it.each(['silent', 'no audio', 'read failure', 'decode failure', 'no grant', 'legacy'] as const)(
  'keeps interaction captions on both surfaces without a speech request: %s', async reason => {
    vi.useFakeTimers()
    const peers = new Set<Channel>()
    class Channel {
      constructor() { peers.add(this) }
      onmessage?: (e: MessageEvent) => void
      postMessage(data: unknown) {
        for (const peer of peers) if (peer !== this) peer.onmessage?.(new MessageEvent('message', { data }))
      }
      close() { peers.delete(this) }
    }
    vi.stubGlobal('BroadcastChannel', Channel)
    const { api, contexts, decode, speak } = audio()
    const original = vi.fn(async () => new ArrayBuffer(20))
    if (reason === 'read failure') original.mockRejectedValueOnce(new Error('file unavailable'))
    if (reason === 'decode failure') decode.mockRejectedValueOnce(new Error('unsupported audio'))
    const pet = { ...remotePet, grant: reason === 'no grant' ? undefined : grant }
    const line: Line = { ...sentence, scene: 'land', text: '信还在！',
      stage: reason === 'legacy' ? undefined : 'collision',
      voice: reason === 'silent' || reason === 'legacy' ? 'silent' : reason === 'no grant' ? 'tts' : 'preferAudio',
      audio: reason === 'no audio' ? undefined : sentence.audio }
    const book = { loadBook: async () => ({ name: '星邮', id: libraryId, lines: [line] }), readAudio: original }
    // A real interaction cue only reaches the player after a paint receipt.
    // Feed an already selected line instead of choosing it in the renderer.
    const receipt = vi.fn(async () => true)
    const mind: NativeScene = { revision: 1, catalogRevision: 1, idleMs: 0,
      plan: async (event) => {
        if (event.name !== (reason === 'legacy' ? 'pet.land' : 'pet.interaction')) return
        return { ticket: { single: { action: 'idle', member: 0, line, libraryId } }, receipt }
      },
    }
    const { result, rerender } = renderHook((paused: boolean) => {
      const speech = useSpeech(true, config, [pet], api)
      const host = useSingleScene({ api: book, speech, muted: false, busy: false, voiceRevision: 1 },
        { pet, open: true, blocked: false, libraryId, mind })
      const surface = useWindowLines(pet, true, paused, undefined, paused)
      return { speech, host, surface }
    }, { initialProps: false })
    await act(async () => { result.current.surface.detail('collision', 1) })
    if (reason === 'legacy') {
      expect(result.current.surface.cue).toBeUndefined()
      await act(async () => result.current.surface.gesture('land', 0, true))
    }
    expect(receipt.mock.calls).toEqual([['playing']])
    expect(result.current.host.cue?.message).toBe(line.text)
    expect(result.current.surface.cue?.message).toBe(line.text)
    expect(result.current.speech.phase).toBe('idle')
    expect(original).toHaveBeenCalledTimes(reason === 'read failure' || reason === 'decode failure' ? 1 : 0)
    expect(decode).toHaveBeenCalledTimes(reason === 'decode failure' ? 1 : 0)
    rerender(true)
    await act(async () => { result.current.surface.detail('collision', 2) })
    rerender(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(result.current.surface.cue).toBeUndefined()
    expect(result.current.host.cue).toBeUndefined()
    expect(api.synthesize).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
    for (const context of contexts) {
      expect(context.source.start).not.toHaveBeenCalled()
      expect(context.close).toHaveBeenCalledOnce()
    }
  },
)

it('never sends an imported line to a network service without its current saved grant', async () => {
  const { api, contexts } = audio()
  const load = vi.fn(async () => new ArrayBuffer(20))
  const { result, rerender } = renderHook((pet: Profile) => useSpeech(true, config, [localPet, pet], api),
    { initialProps: remotePet })
  const authorized = { ...remotePet, grant }
  const report = vi.fn()
  const play = (item = sentence) => act(async () => { result.current.line(authorized, libraryId, item, load, Infinity, {mode:'follow',report}) })
  for (const saved of [undefined, { ...grant, revision: 0 }, { ...grant, libraryId: 'lib-other' },
    { ...grant, serviceId: 'other' }]) {
    rerender({ ...remotePet, grant: saved })
    await play({ ...sentence, voice: 'tts' })
    expect(result.current.phase).toBe('idle')
    await play()
    expect(report).toHaveBeenLastCalledWith('voice-audio',expect.objectContaining({fallback:1,needsGrant:1,adjusted:0}))
    expect(result.current.phase).toBe('playing')
    act(() => result.current.stopLine())
  }
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(load).toHaveBeenCalledTimes(4)
  expect(load).toHaveBeenCalledWith('installed-token')
  expect(contexts[0]!.gain.gain.value).toBe(0.2)
  rerender(authorized)
  await play()
  expect(api.synthesize).toHaveBeenCalledExactlyOnceWith({
    requestId: expect.any(String), serviceId: grant.serviceId, revision: grant.revision,
    petId: remotePet.id, generation: remotePet.generation, line: { libraryId, id: 'hello' },
    params: expect.objectContaining({ volume: 20 }), text: sentence.text,
  })
  expect(load).toHaveBeenCalledTimes(4)
  rerender(remotePet)
  expect(contexts.at(-1)!.source.stop).toHaveBeenCalledOnce()
})

it('gives a saved work voice choice precedence and selects one playable source before attempting playback', async () => {
  const { api, speak } = audio()
  const load = vi.fn(async () => new ArrayBuffer(24))
  const pet = { ...remotePet, grant }
  const { result, rerender } = renderHook((profile: Profile) => useSpeech(true, config, [localPet, profile], api),
    { initialProps: pet })
  const play = (item = sentence) => act(async () => { result.current.line(pet, libraryId, item, load) })
  rerender({ ...pet, dialogue: { libraryId, voice: 'silent', idleSeconds: 0 } })
  await play()
  rerender({ ...pet, dialogue: { libraryId, voice: 'audio', idleSeconds: 0 } })
  await play({ ...sentence, audio: undefined })
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
  await play()
  expect(load).toHaveBeenCalledOnce()
  act(() => result.current.stopLine())
  rerender(pet)
  await play({ ...sentence, voice: 'preferAudio' })
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(load).toHaveBeenCalledTimes(2)
  act(() => result.current.stopLine())
  api.synthesize.mockRejectedValueOnce('ttsRateLimit')
  await play({ ...sentence, voice: 'preferAudio', audio: undefined })
  expect(api.synthesize).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledTimes(2)
  expect(result.current.chatError(remotePet.id)).toBe('')
  expect(result.current.phase).toBe('idle')
  act(() => result.current.line(localPet, libraryId, sentence, load))
  expect(speak).toHaveBeenCalledOnce()
  expect(speak.mock.calls[0]![0].text).toBe(sentence.text)
})

it('drops automatic lines during manual playback and cancels only automatic work on a preview or read', async () => {
  const { api, contexts, speak, cancel } = audio()
  const load = vi.fn(async () => new ArrayBuffer(32))
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  const line = () => result.current.line(localPet, libraryId, sentence, load)
  act(() => {
    line()
    result.current.stopChat()
    result.current.stopPreview()
  })
  expect(cancel).not.toHaveBeenCalled()
  act(() => {
    result.current.read(localPet, turn)
    line()
  })
  expect(cancel).toHaveBeenCalledOnce()
  expect(speak).toHaveBeenCalledTimes(2)
  expect(result.current.waiting).toBe(0)
  await act(async () => {
    result.current.stopChat()
    line()
    result.current.sample(load, '工作台原音')
    line()
    result.current.stopLine()
  })
  expect(cancel).toHaveBeenCalledTimes(3)
  expect(result.current.previewing).toBe(true)
  expect(result.current.name).toBe('工作台原音')
  expect(contexts[0]!.source.start).toHaveBeenCalledOnce()
  act(() => result.current.stopPreview())
  expect(result.current.previewing).toBe(false)
  expect(contexts[0]!.source.stop).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledOnce()
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('cancels slow line synthesis, ignores stopped sample bytes and never retries after failure', async () => {
  vi.useFakeTimers()
  const { api, decode, contexts } = audio()
  const pet = { ...remotePet, grant }
  const { result } = renderHook(() => useSpeech(true, config, [localPet, pet], api))
  let finish!: (bytes: ArrayBuffer) => void
  const load = () => new Promise<ArrayBuffer>(resolve => { finish = resolve })
  api.synthesize.mockImplementationOnce(load)
  act(() => {
    result.current.line(pet, libraryId, sentence, load)
    vi.advanceTimersByTime(6000)
  })
  expect(api.synthesize).toHaveBeenCalledOnce()
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(api.synthesize.mock.calls[0]![0].requestId)
  await act(async () => finish(new ArrayBuffer(32)))
  await act(async () => {
    result.current.sample(load, '试听')
    result.current.stopPreview()
    finish(new ArrayBuffer(32))
  })
  expect(contexts.every(context => context.close.mock.calls.length === 1)).toBe(true)
  expect(decode).not.toHaveBeenCalled()
  await act(async () => result.current.sample(async () => { throw Error('private path') }, '试听'))
  expect(result.current.previewError).toBe('读取语音文件失败。')
})

it('lets a new touch interrupt idle speech, and never starts a late line after its bubble expires', async () => {
  vi.useFakeTimers()
  const { api, speak, cancel, decode } = audio()
  const pet = { ...remotePet, grant }
  const { result } = renderHook(() => useSpeech(true, config, [localPet, pet], api))
  const load = vi.fn()
  api.synthesize.mockImplementationOnce(() => new Promise(() => {}))
  act(() => {
    result.current.line(localPet, libraryId, { ...sentence, scene: 'idle' }, load)
    result.current.line(pet, libraryId, { ...sentence, scene: 'head' }, load, Date.now() + 3500)
    result.current.line(localPet, libraryId, { ...sentence, scene: 'idle' }, load)
  })
  expect(speak).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
  expect(api.synthesize).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(3500))
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(result.current.phase).toBe('idle')
  expect(load).not.toHaveBeenCalled()
  expect(decode).not.toHaveBeenCalled()
})

it('discards queued speech for one changed memory space and leaves the other speaker alone', async () => {
  const { api, speak, cancel } = audio()
  const bound = { ...remotePet, chat: { mode: 'inherit' as const, serviceId: null, generation: 2,
    model: null, authorized: true, personaRevision: 4, memoryRevision: 2 } }
  const { result, rerender } = renderHook(({ owner }) => useSpeech(true, config, [localPet, owner], api),
    { initialProps: { owner: bound } })
  act(() => {
    result.current.read(localPet, turn)
    result.current.read(bound, turn)
  })
  expect(speak).toHaveBeenCalledOnce()
  expect(result.current.waiting).toBe(1)
  rerender({ owner: { ...bound, chat: { ...bound.chat, memoryRevision: 3 } } })
  expect(result.current.waiting).toBe(0)
  expect(cancel).not.toHaveBeenCalled()
  act(() => result.current.read(bound, turn))
  expect(result.current.waiting).toBe(0)
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('routes a single utterance by instance across reorder, disabling and a stale playback callback', async () => {
  const { api, speak, cancel } = audio()
  const a = { ...localPet, name: '星星', id: 'pet-' + '4'.repeat(32) }
  const b = { ...a, id: 'pet-' + '5'.repeat(32) }
  const { result, rerender } = renderHook(roster => useSpeech(true, config, roster, api),
    { initialProps: [a, b] })
  act(() => {
    result.current.read(a, { ...turn, reply: '发给甲' })
    result.current.read(a, { ...turn, reply: '发给甲' })
    result.current.read(b, { ...turn, reply: '发给乙' })
  })
  expect(result.current.speaking).toBe(a.id)
  expect(result.current.waiting).toBe(1)
  const stale = speak.mock.calls[0]![0].onend!
  rerender([b, a])
  expect(result.current.speaking).toBe(a.id)
  expect(speak).toHaveBeenCalledOnce()
  await act(async () => { rerender([b, { ...a, enabled: false }]) })
  expect(cancel).toHaveBeenCalledOnce()
  expect(result.current.speaking).toBe(b.id)
  expect(speak.mock.calls.map(([entry]) => entry.text)).toEqual(['发给甲', '发给乙'])
  await act(async () => stale.call(speak.mock.calls[0]![0], new Event('end') as SpeechSynthesisEvent))
  expect(result.current.speaking).toBe(b.id)
  rerender([])
  expect(result.current.speaking).toBeUndefined()
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('does not upgrade missing original audio to a paid request in a recipient', async () => {
  const { api } = audio()
  const strict = { ...api, requireExplicitLineTts: true }
  const pet = { ...remotePet, grant }
  const { result } = renderHook(() => useSpeech(true, config, [pet], strict))
  const load = vi.fn(async () => new ArrayBuffer(20))
  await act(async () => {
    result.current.line(pet, libraryId, { ...sentence, voice: 'preferAudio', audio: undefined }, load)
  })
  expect(result.current.phase).toBe('idle')
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
  await act(async () => { result.current.line(pet, libraryId, sentence, load) })
  expect(api.synthesize).toHaveBeenCalledOnce()
})

it('uses actual utterance boundaries once, with no callbacks after stop or remote retry on failure', async () => {
  const { api, speak, contexts } = audio()
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  const play = vi.fn()
  const clear = vi.fn()
  const make = () => {
    const stream = replyStream(2, true, play, clear)
    stream.append(JSON.stringify({ seq: 1, text: turn.reply, anchors: [[0, 1], [2, 0], [4, 1]] }))
    stream.visible(turn.reply.length)
    return stream.speech
  }
  act(() => result.current.read(localPet, turn, make()))
  expect(play).not.toHaveBeenCalled()
  const utterance = speak.mock.calls[0]![0]
  expect(utterance.text).toBe(turn.reply)
  const boundary = utterance.onboundary!.bind(utterance)
  act(() => {
    utterance.onstart!({} as SpeechSynthesisEvent)
    boundary({ charIndex: 3 } as SpeechSynthesisEvent)
    boundary({ charIndex: 2 } as SpeechSynthesisEvent)
    result.current.stop()
    boundary({ charIndex: 4 } as SpeechSynthesisEvent)
  })
  expect(clear).toHaveBeenCalledOnce()
  expect(play.mock.calls).toEqual([[1], [0]])
  await act(async () => result.current.read(remotePet, turn, make()))
  expect(api.synthesize.mock.calls[0]![0].text).toBe(turn.reply)
  expect(play.mock.calls).toEqual([[1], [0], [1]])
  act(() => contexts[0]!.source.onended!())
  expect(clear).toHaveBeenCalledTimes(2)
  api.synthesize.mockRejectedValueOnce('ttsAudio')
  await act(async () => result.current.read(remotePet, turn, make()))
  expect(api.synthesize).toHaveBeenCalledTimes(2)
  expect(clear).toHaveBeenCalledTimes(3)
  expect(play).toHaveBeenCalledTimes(3)
})

it('keeps a missing interaction sound local even with an existing remote reading grant', async () => {
  const { api } = audio()
  const pet = { ...remotePet, grant }
  const { result, rerender } = renderHook((p: Profile) => useSpeech(true, config, [p], api), { initialProps: pet as Profile })
  const load = vi.fn(async () => new ArrayBuffer(20))
  const item: Line = { ...sentence, scene: 'play', stage: 'lift', voice: 'preferAudio', audio: undefined }
  await act(async () => { result.current.line(pet, libraryId, item, load) })
  rerender(remotePet)
  await act(async () => { result.current.line(pet, libraryId, { ...item, voice: 'tts' }, load) })
  expect(result.current.phase).toBe('idle')
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
  rerender(pet)
  await act(async () => { result.current.line(pet, libraryId, { ...item, voice: 'tts' }, load) })
  expect(api.synthesize).toHaveBeenCalledOnce()
})

it('expires an unstarted local fallback but lets a voice that started on time finish after the caption', () => {
  vi.useFakeTimers()
  const { api, speak, cancel } = audio()
  const { result } = renderHook(() => useSpeech(true, config, pets, api))
  const load = vi.fn()
  const item: Line = { ...sentence, scene: 'play', stage: 'lift', voice: 'preferAudio', audio: undefined }
  const play = () => act(() => result.current.line(localPet, libraryId, item, load, Date.now() + 3500))
  play()
  const first = speak.mock.calls[0]![0]
  const lateStart = first.onstart!.bind(first)
  act(() => vi.advanceTimersByTime(3500))
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(result.current.phase).toBe('idle')
  play()
  const second = speak.mock.calls[1]![0]
  act(() => {
    lateStart({} as SpeechSynthesisEvent)
    vi.advanceTimersByTime(3499)
    second.onstart!({} as SpeechSynthesisEvent)
    vi.advanceTimersByTime(1000)
  })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(result.current.phase).toBe('playing')
  act(() => second.onend!({} as SpeechSynthesisEvent))
  expect(result.current.phase).toBe('idle')
  expect(load).not.toHaveBeenCalled()
  expect(api.synthesize).not.toHaveBeenCalled()
})

it('limits an exact still to the original source selected by saved preferences and current grants', async () => {
  const { api, speak } = audio()
  const load = vi.fn(async () => new ArrayBuffer(24))
  const { result, rerender } = renderHook(({ pet, synthesis }: { pet: Profile; synthesis: boolean }) =>
    useSpeech(true, config, [pet], api, synthesis), { initialProps: { pet: remotePet, synthesis: true } })
  const authorized = { ...remotePet, grant }
  const play = async (voice: Line['voice'] = 'preferTts') => {
    await act(async () => result.current.line(remotePet, libraryId, { ...sentence, voice }, load,
      Infinity, undefined, 'recording-only'))
    act(() => result.current.stopLine())
  }
  await play()
  expect(load).toHaveBeenCalledExactlyOnceWith(sentence.audio)
  rerender({ pet: authorized, synthesis: true })
  await play()
  await play('tts')
  expect(load).toHaveBeenCalledOnce()
  rerender({ pet: authorized, synthesis: false })
  await play()
  expect(load).toHaveBeenCalledTimes(2)
  rerender({ pet: { ...authorized, dialogue: { libraryId, voice: 'silent', idleSeconds: 0 } }, synthesis: false })
  await play('audio')
  expect(load).toHaveBeenCalledTimes(2)
  rerender({ pet: { ...authorized, dialogue: { libraryId, voice: 'audio', idleSeconds: 0 } }, synthesis: true })
  await play('tts')
  await play('silent')
  expect(load).toHaveBeenCalledTimes(4)
  rerender({ pet: remotePet, synthesis: true })
  await play('silent')
  await play()
  expect(load).toHaveBeenCalledTimes(5)
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(speak).not.toHaveBeenCalled()
})

it('does not synthesize a still with an available system voice or a missing recording', async () => {
  const { api, speak } = audio()
  const load = vi.fn(async () => new ArrayBuffer(24))
  const { result } = renderHook(() => useSpeech(true, config, [localPet], api))
  for (const item of [sentence, { ...sentence, voice: 'preferAudio' as const, audio: undefined }]) {
    await act(async () => result.current.line(localPet, libraryId, item, load, Infinity, undefined, 'recording-only'))
  }
  expect(load).not.toHaveBeenCalled()
  expect(speak).not.toHaveBeenCalled()
  expect(api.synthesize).not.toHaveBeenCalled()
  act(() => result.current.line(localPet, libraryId, sentence, load))
  expect(speak).toHaveBeenCalledOnce()
})

it.each(['audio', 'preferAudio', 'preferTts'] as const)(
  'plays a bundled %s line with recipient synthesis off and stops on mute', async voice => {
    const { api, contexts, speak } = audio()
    const pet = { ...remotePet, tts: { disabled: true } }
    const load = vi.fn(async () => new ArrayBuffer(24))
    const { result, rerender } = renderHook((enabled: boolean) => useSpeech(enabled, config, [pet], api, false),
      { initialProps: true })
    await act(async () => result.current.line(pet, libraryId, { ...sentence, voice }, load))
    expect(load).toHaveBeenCalledExactlyOnceWith(sentence.audio)
    expect(contexts[0]!.source.start).toHaveBeenCalledOnce()
    rerender(false)
    expect(contexts[0]!.source.stop).toHaveBeenCalledOnce()
    await act(async () => result.current.line(pet, libraryId, { ...sentence, voice }, load))
    expect(load).toHaveBeenCalledOnce()
    expect(api.synthesize).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
  })

it.each(['house', 'zero', 'off', 'silent', 'tts', 'missing', 'inline'] as const)(
  'keeps a disabled voice from requesting audio or synthesis for %s', async reason => {
    const { api, contexts, speak } = audio()
    const load = vi.fn(async () => new ArrayBuffer(24))
    const pet = { ...remotePet, grant, tts: { ...remotePet.tts, disabled: true, volume: reason === 'zero' ? 0 : 20 } }
    const { result } = renderHook(() => useSpeech(true, config, [pet], api, reason === 'house'))
    const line: Line = { ...sentence, voice: reason === 'silent' || reason === 'tts' ? reason : 'preferAudio',
      audio: reason === 'missing' ? undefined : sentence.audio }
    await act(async () => result.current.line(pet, reason === 'inline' ? undefined : libraryId,
      line, load, Infinity, { mode: reason === 'off' ? 'off' : 'follow' }))
    expect(load).not.toHaveBeenCalled()
    expect(contexts).toHaveLength(0)
    expect(api.synthesize).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
  })

it('withdraws synthesis permission mid-request without disabling original audio or replaying stale bytes', async () => {
  const { api, contexts, decode } = audio()
  const pet = { ...remotePet, grant }
  const { result, rerender } = renderHook((synthesis: boolean) => useSpeech(true, config, [pet], api, synthesis),
    { initialProps: true })
  let resolve!: (bytes: ArrayBuffer) => void
  api.synthesize.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const item: Line = { ...sentence, scene: 'land', stage: 'collision', voice: 'tts' }
  const load = vi.fn(async () => new ArrayBuffer(24))
  act(() => result.current.line(pet, libraryId, item, load))
  rerender(false)
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(api.synthesize.mock.calls[0]![0].requestId)
  await act(async () => resolve(new ArrayBuffer(32)))
  expect(decode).not.toHaveBeenCalled()
  await act(async () => result.current.line(pet, libraryId, { ...item, voice: 'preferTts' }, load))
  expect(load).toHaveBeenCalledExactlyOnceWith(sentence.audio)
  expect(contexts.at(-1)!.source.start).toHaveBeenCalledTimes(1)
  rerender(true)
  expect(api.synthesize).toHaveBeenCalledTimes(1)
})

it('requires separate line expression consent and reports cancellation without a late replay', async () => {
  const {api,contexts} = audio()
  const report = vi.fn(), read = vi.fn(async()=>new ArrayBuffer(16))
  const saved:Profile = {...remotePet,grant}
  const {result,rerender} = renderHook((p:Profile)=>useSpeech(true,config,[p],api),{initialProps:saved})
  const line = (speed=1.1) => act(async()=>result.current.line(saved,libraryId,{...sentence,voice:'tts'},
    read,Infinity,{mode:'fixed',style:'bright',speed,report}))
  await line()
  expect(report).toHaveBeenCalledWith('voice-unconfirmed',expect.anything())
  const approved = {...saved,grant:{...grant,expressive:true}}
  rerender(approved)
  await line(1.5)
  expect(api.synthesize).not.toHaveBeenCalled()
  let release!: (bytes:ArrayBuffer)=>void
  api.synthesize.mockReturnValueOnce(new Promise(resolve=>{release=resolve}))
  await line()
  expect(api.synthesize).toHaveBeenCalledExactlyOnceWith({
    requestId:expect.any(String),serviceId:'server',revision:3,petId:saved.id,generation:saved.generation,
    line:{libraryId,id:'hello'},text:sentence.text,
    params:{voice:'',language:'',volume:20,speed:1.1,pitch:1,emotion:'轻快',instructions:''},
  })
  expect(report).toHaveBeenCalledWith('voice-http',expect.objectContaining({adjusted:1,emotion:1,pitch:0}))
  rerender(saved)
  expect(api.cancel).toHaveBeenCalledOnce()
  await act(async()=>release(new ArrayBuffer(16)))
  expect(report).toHaveBeenLastCalledWith('voice-cancelled')
  expect(contexts.every(x=>!x.source.start.mock.calls.length)).toBe(true)
  expect(read).not.toHaveBeenCalled()
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/我来啦|voice.example|private-ref/)
})

it('never synthesizes muted or zero-volume expressions, and uses the original audio at most once', async () => {
  const {api,speak} = audio()
  const load = vi.fn(async()=>new ArrayBuffer(16))
  const saved:Profile = {...remotePet,grant:{...grant,expressive:true}}
  const {result,rerender} = renderHook((p:Profile)=>useSpeech(true,config,[p],api),{initialProps:saved})
  const line = (mode:'off'|'relative') => act(async()=>result.current.line(saved,libraryId,
    {...sentence,voice:'preferAudio'},load,Infinity,{mode,speed:1.1}))
  await line('off')
  rerender({...saved,tts:{...saved.tts,volume:0}})
  await line('relative')
  rerender({...saved,tts:{...saved.tts,disabled:true}})
  await line('relative')
  expect(load).not.toHaveBeenCalled()
  rerender(saved)
  await line('relative')
  await line('relative')
  expect(load).toHaveBeenCalledOnce()
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(speak).not.toHaveBeenCalled()
})

it('speaks one authorized local reminder without queueing, replays, or sending anything remotely', () => {
  const { api, speak, cancel } = audio()
  const { result, rerender } = renderHook((enabled: boolean) => useSpeech(enabled, config, pets, api), { initialProps: true })
  const announce = (pet: Profile, expires = Date.now() + 2000) => {
    act(() => { result.current.remind(pet, '额度不多啦', expires) })
  }
  announce(remotePet)
  announce(localPet, Date.now())
  expect(api.synthesize).not.toHaveBeenCalled()
  expect(speak).not.toHaveBeenCalled()
  announce(localPet)
  announce(localPet)
  expect(speak).toHaveBeenCalledOnce()
  expect(result.current.waiting).toBe(0)
  rerender(false)
  expect(cancel).toHaveBeenCalledOnce()
  announce(localPet)
  rerender(true)
  const resume = result.current.interrupt()
  announce(localPet)
  resume()
  expect(speak).toHaveBeenCalledOnce()
})
