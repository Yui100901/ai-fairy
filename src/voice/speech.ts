import { useEffect, useLayoutEffect, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Turn } from '../panels/chat/useConversation'
import { defaultTts, endpoint, resolveSpeech, type PreviewRequest, type Request, type TtsApi, type TtsConfig } from './tts'
import { localVoices, speakLocal, speakRemote, voiceProblem, type Events } from './speechPlayer'

export { voiceKey, selectVoice, voiceProblem } from './speechPlayer'

export function useLocalVoices(active = true) {
  const [voices, set] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    if (!active || !window.speechSynthesis) return
    const refresh = () => set(localVoices())
    refresh()
    window.speechSynthesis.addEventListener?.('voiceschanged', refresh)
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', refresh)
  }, [active])
  return voices
}

interface Context {
  enabled: boolean
  config: TtsConfig
  pets?: Profile[]
  api?: TtsApi
}
interface Entry {
  key: string
  name: string
  owner?: PetId
  standalone?: Profile
  stamp: string
  local: boolean
  volume: number
  request: Request
}
interface Task extends Events {
  entry: Entry
  timer: number
  phase: 'playing' | 'synthesizing'
}
type Phase = Task['phase'] | 'idle' | 'queued'
interface View {
  name: string
  phase: Phase
  waiting: number
  previewPhase: Phase
  error: string
  previewError: string
  chatError: string
}

const idle: View = {
  name: '', phase: 'idle', waiting: 0, previewPhase: 'idle', error: '', previewError: '', chatError: '',
}
const fallback = defaultTts()

// Keep a draft independent of saved preferences, but invalidate it when its
// saved basis changes. Ordinary replies depend only on their effective settings.
function stamp(config: TtsConfig, pet?: Profile, previewService?: string) {
  const owner = pet && [pet.id, pet.runtime, pet.generation, pet.accountRef]
  if (previewService) return JSON.stringify([owner, config.services.find(s => s.serviceId === previewService),
    config.global, pet?.tts ?? pet?.voice])
  const { service, params, error } = resolveSpeech(config, pet)
  return JSON.stringify([owner, service, params, error])
}

function playback(report: (view: View) => void) {
  let context: Context = { enabled: false, config: fallback }
  let waiting: Entry[] = []
  let active: Task | undefined
  let recording = false
  let failure: { message: string; owner?: PetId; preview: boolean } | undefined

  function publish() {
    report({
      name: active?.entry.name ?? waiting[0]?.name ?? '',
      phase: active?.phase ?? (waiting.length ? 'queued' : 'idle'),
      waiting: waiting.length,
      previewPhase: active?.entry.request.preview ? active.phase
        : waiting.some(e => e.request.preview) ? 'queued' : 'idle',
      error: failure?.message ?? '',
      previewError: failure?.preview ? failure.message : '',
      chatError: failure && !failure.preview ? failure.message : '',
    })
  }

  function valid(entry: Entry) {
    if (!context.enabled || recording || document.hidden || (!entry.local && !context.api)) return false
    const pet = context.pets ? context.pets.find(p => p.id === entry.owner) : entry.standalone
    if (entry.owner && !pet) return false
    return stamp(context.config, pet, entry.request.preview && entry.request.serviceId) === entry.stamp
  }

  function retire(task: Task, cancel: boolean) {
    active = undefined
    window.clearTimeout(task.timer)
    try { task.release?.(cancel) } catch { /* A closed audio device cannot block the queue. */ }
  }

  function next() {
    if (active) return publish()
    let entry = waiting.shift()
    while (entry && !valid(entry)) entry = waiting.shift()
    if (!entry) return publish()

    function timeout() {
      if (active !== task) return
      const message = task.phase === 'playing' ? '朗读超时，已停止播放。' : '语音合成超时，请检查服务状态。'
      done(true, message)
    }
    function done(cancel: boolean, message?: string) {
      if (active !== task) return
      retire(task, cancel)
      if (message) failure = { message, owner: task.entry.owner, preview: !!task.entry.request.preview }
      next()
    }
    const task: Task = {
      entry, phase: 'synthesizing', timer: window.setTimeout(timeout, 90_000),
      current() {
        if (active !== task) return false
        if (valid(task.entry)) return true
        done(true)
        return false
      },
      playing() {
        if (active !== task) return
        window.clearTimeout(task.timer)
        task.timer = window.setTimeout(timeout, 610_000)
        task.phase = 'playing'
        publish()
      },
      finish: message => done(false, message),
    }
    active = task
    if (entry.local) speakLocal(entry.request.text, entry.request.params, task)
    else {
      publish()
      void speakRemote(context.api!, entry.request, entry.volume, task)
    }
  }

  function remove(matches: (entry: Entry) => boolean, clearError = false) {
    const cleared = clearError && !!failure
    if (cleared) failure = undefined
    const count = waiting.length
    waiting = waiting.filter(e => !matches(e))
    if (active && matches(active.entry)) {
      retire(active, true)
      // All affected conversations must be retired in this render before
      // another request can be handed to the system or the network.
      if (waiting.length) queueMicrotask(next)
    } else if (!cleared && count === waiting.length) return
    publish()
  }

  function configure(updated: Context) {
    const muting = context.enabled && !updated.enabled
    context = updated
    remove(entry => !valid(entry), muting)
  }

  function stop(id?: PetId) {
    remove(e => !id || e.owner === id, !id || failure?.owner === id)
  }
  function stopChat(id?: PetId) {
    remove(e => !e.request.preview && (!id || e.owner === id), !failure?.preview && (!id || failure?.owner === id))
  }
  const stopPreview = () => remove(e => !!e.request.preview, failure?.preview)
  function interrupt() {
    recording = true
    stop()
    return () => { recording = false }
  }

  function enqueue(text: string, pet?: Profile, preview?: PreviewRequest, key?: string) {
    function reject(message: string) {
      failure = { message, owner: pet?.id, preview: !!preview }
      publish()
    }
    if (!context.enabled || recording || document.hidden) return reject('当前已静音或正在录音，暂时无法朗读。')
    if (key && (active?.entry.key === key || waiting.some(e => e.key === key))) return
    const limit = preview ? 200 : 8000
    if (!text.trim() || text.length > 2 * limit || [...text].length > limit) {
      return reject((preview ? '试听短句' : '朗读内容') + '应为 1 至 ' + limit + ' 个字符。')
    }
    const { service, params, capabilities, error: issue } = resolveSpeech(preview?.config ?? context.config, pet)
    if (!service || issue) return reject(issue || '语音服务不可用。')
    const local = service.kind === 'system'
    if (!local && (!context.api || !window.AudioContext)) return reject('此环境无法播放合成音频。')
    if (!local && preview && !(preview.change?.confirmed && preview.change.serviceId === service.serviceId)) {
      return reject('请先确认试听的发送目标。')
    }
    const requestId = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint8Array(16)).join('-')
    const request: Request = {
      requestId, serviceId: service.serviceId, revision: service.revision, text, params,
      ...(preview
        ? { preview: structuredClone({ config: preview.config, preferences: pet?.tts, change: preview.change }) }
        : { petId: pet!.id, generation: pet!.generation }),
    }
    const saved = preview && context.pets ? context.pets.find(p => p.id === pet?.id) : pet
    const entry: Entry = {
      request, local, key: key ?? requestId, owner: pet?.id, name: pet?.name ?? service.name,
      standalone: context.pets ? undefined : pet,
      volume: capabilities.serverVolume ? 100 : params.volume,
      stamp: stamp(context.config, saved, preview && service.serviceId),
    }
    if (!valid(entry) || saved?.generation !== pet?.generation) return reject('精灵或服务已变更，请重新选择。')
    failure = undefined
    waiting.push(entry)
    next()
  }

  function read(pet: Profile, turn: Turn) {
    if (turn.error || turn.stopped || !turn.reply.trim()) return
    enqueue(turn.reply, pet, undefined, JSON.stringify([pet.id, pet.generation, turn.session, turn.id]))
  }
  function preview(draft: PreviewRequest) {
    enqueue(draft.text, draft.pet, draft)
  }
  return { configure, controls: { stop, stopChat, stopPreview, interrupt, read, preview } }
}

export function useSpeech(enabled: boolean, config: TtsConfig = fallback, pets?: Profile[], api?: TtsApi) {
  const voices = useLocalVoices(enabled)
  const [view, report] = useState(idle)
  const [queue] = useState(() => playback(report))
  useLayoutEffect(() => { queue.configure({ enabled, config, pets, api }) }, [enabled, config, pets, api, queue])
  useLayoutEffect(() => {
    const stop = () => queue.controls.stop()
    const hidden = () => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', hidden)
    document.addEventListener('freeze', stop)
    window.addEventListener('pagehide', stop)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      document.removeEventListener('freeze', stop)
      window.removeEventListener('pagehide', stop)
      queue.configure({ enabled: false, config: fallback })
    }
  }, [queue])

  function options(pet: Profile) {
    if (!enabled) return { available: false, hint: '' }
    const { service, params, error } = resolveSpeech(config, pet)
    if (error || !service) return { available: false, hint: error || '请重新选择语音服务。' }
    if (service.kind === 'system') {
      const hint = voiceProblem(voices, params.voice, params.language)
      return { available: !hint, hint }
    }
    if (!api || !window.AudioContext) return { available: false, hint: '此环境无法播放合成音频。' }
    try {
      const host = new URL(endpoint(service)).host
      return { available: true, hint: '点击朗读会将所选回复发送至 ' + service.name + '（' + host + '），可能收费。' }
    } catch { return { available: false, hint: '请检查语音服务地址。' } }
  }
  return { ...queue.controls, ...view, previewing: view.previewPhase !== 'idle',
    options, available: (pet: Profile) => options(pet).available }
}

export type Speech = ReturnType<typeof useSpeech>
