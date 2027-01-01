import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useEnvironment, type SceneEnvironment } from '../runtime/environment'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Line } from '../studio/model'
import type { Turn } from '../panels/chat/useConversation'
import { defaultTts, endpoint, resolveSpeech, type PreviewRequest, type Request, type TtsApi, type TtsConfig } from './tts'
import { adaptVoice, type FrozenVoice, type VoiceReport } from './expression'
import { localVoices, playAudio, speakLocal, speakRemote, voiceProblem, type Events } from './speechPlayer'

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
  synthesis?: boolean
  config: TtsConfig
  pets?: Profile[]
  api?: TtsApi
}
interface SpeechSync {
  start(): void
  boundary(offset: number): void
  finish(): void
}
type Entry = {
  sync?: SpeechSync
  key: string
  name: string
  owner?: PetId
  standalone?: Profile
  stamp: string
  volume: number
} & ({ kind: 'preview' | 'chat' } | { kind: 'line'; idle: boolean; expires: number; reminder?: boolean; report?: VoiceReport })
  & ({ load: () => Promise<ArrayBuffer> } | { request: Request; local: boolean })
interface Task extends Events {
  entry: Entry
  timer: number
  phase: 'playing' | 'synthesizing'
}
type Phase = Task['phase'] | 'idle' | 'queued'
type Failure =
  | { kind: 'chat'; owner: PetId; stamp: string; message: string }
  | { kind: 'preview'; owner?: PetId; message: string }
interface View {
  speaking?: PetId
  name: string
  phase: Phase
  waiting: number
  previewPhase: Phase
  previewError: string
  chatError: (owner: PetId) => string
}

const idle: View = {
  name: '', phase: 'idle', waiting: 0, previewPhase: 'idle', previewError: '', chatError: () => '',
}
const fallback = defaultTts()
const newKey = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint8Array(16)).join('-')

// Keep a draft independent of saved preferences, but invalidate it when its
// saved basis changes. Ordinary replies depend only on their effective settings.
function stamp(config: TtsConfig, pet?: Profile, previewService?: string) {
  const direct = pet?.chat?.mode === 'direct' || pet?.chat?.mode === 'inherit'
  const owner = pet && [pet.id, direct ? null : [pet.runtime, pet.generation, pet.accountRef],
    pet.chat?.generation, pet.chat?.personaRevision, pet.chat?.memoryRevision, pet.chat?.authorized]
  if (previewService) return JSON.stringify([owner, config.services.find(s => s.serviceId === previewService),
    config.global, pet?.tts ?? pet?.voice])
  const { service, params, error } = resolveSpeech(config, pet)
  return JSON.stringify([owner, service, params, error])
}

function lineStamp(config: TtsConfig, pet: Profile) {
  return JSON.stringify([stamp(config, pet), pet.revision, pet.appearance, pet.packId, pet.dialogue, pet.grant])
}

function playback(report: (view: View) => void, env: SceneEnvironment) {
  let context: Context = { enabled: false, config: fallback }
  let waiting: Entry[] = []
  let active: Task | undefined
  let recording = false
  // Each original owns its last error. A settings audition has a separate slot.
  const failures = new Map<PetId | null, Failure>()

  function failed({ kind, owner, stamp }: Pick<Entry, 'kind' | 'owner' | 'stamp'>, message: string) {
    if (kind === 'preview') failures.set(null, { kind, owner, message })
    if (kind === 'chat' && owner) failures.set(owner, { kind, owner, stamp, message })
  }

  function publish() {
    // Keep configuration stamps and request data out of the UI snapshot.
    const messages = new Map(Array.from(failures, ([id, failure]) => [id, failure.message] as const))
    report({
      speaking: active?.phase === 'playing' && active.entry.kind === 'chat' ? active.entry.owner : undefined,
      name: active?.entry.name ?? waiting[0]?.name ?? '',
      phase: active?.phase ?? (waiting.length ? 'queued' : 'idle'),
      waiting: waiting.length,
      previewPhase: active?.entry.kind === 'preview' ? active.phase
        : waiting.some(e => e.kind === 'preview') ? 'queued' : 'idle',
      previewError: messages.get(null) ?? '',
      chatError: id => messages.get(id) ?? '',
    })
  }

  function valid(entry: Entry) {
    if (!context.enabled || recording || !env.visible()) return false
    if (entry.kind === 'line' && active?.phase !== 'playing' && env.now() >= entry.expires) return false
    if ('load' in entry) {
      if (!window.AudioContext) return false
      if (entry.kind === 'preview') return true
    } else if (context.synthesis === false || (!entry.local && !context.api)) return false
    const pet = context.pets ? context.pets.find(p => p.id === entry.owner) : entry.standalone
    if (entry.owner && !pet?.enabled) return false
    if (entry.kind === 'line') return !!pet && lineStamp(context.config, pet) === entry.stamp
    const preview = 'request' in entry && entry.request.preview ? entry.request.serviceId : undefined
    return stamp(context.config, pet, preview) === entry.stamp
  }

  function retire(task: Task, cancel: boolean, reason = 'voice-cancelled') {
    active = undefined
    if (task.entry.kind === 'line' && reason) task.entry.report?.(reason)
    task.entry.sync?.finish()
    env.cancel(task.timer)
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
      done(true, message, 'voice-expired')
    }
    function done(cancel: boolean, message?: string, reason?: string) {
      if (active !== task) return
      retire(task, cancel, reason ?? (message ? 'voice-failed' : cancel ? 'voice-cancelled' : ''))
      if (message) failed(task.entry, message)
      next()
    }
    const task: Task = {
      entry, phase: 'synthesizing', timer: env.delay(timeout, entry.kind === 'line' ? entry.expires - env.now() : 90_000),
      current() {
        if (active !== task) return false
        if (valid(task.entry)) return true
        done(true)
        return false
      },
      playing() {
        if (active !== task) return
        env.cancel(task.timer)
        task.timer = env.delay(timeout, 610_000)
        task.phase = 'playing'
        publish()
      },
      started() { if (active === task) task.entry.sync?.start() },
      boundary(offset) { if (active === task) task.entry.sync?.boundary(offset) },
      finish: message => done(false, message),
    }
    active = task
    if ('load' in entry) {
      publish()
      void playAudio(entry.load, entry.volume, task)
    } else if (entry.local) {
      const automatic = entry.kind === 'line'
      if (automatic) publish()
      speakLocal(entry.request.text, entry.request.params, task, automatic)
    } else {
      publish()
      void speakRemote(context.api!, entry.request, entry.volume, task)
    }
  }

  function remove(matches: (entry: Entry) => boolean, clear?: (failure: Failure) => boolean) {
    const queued = waiting.length
    const errors = failures.size
    if (clear) {
      for (const [id, failure] of failures) if (clear(failure)) failures.delete(id)
    }
    waiting = waiting.filter(e => !matches(e))
    if (active && matches(active.entry)) {
      retire(active, true)
      // All affected conversations must be retired in this render before
      // another request can be handed to the system or the network.
      if (waiting.length) queueMicrotask(next)
    } else if (queued === waiting.length && errors === failures.size) return
    publish()
  }

  function configure(updated: Context) {
    const muting = context.enabled && !updated.enabled
    const changed = context.config !== updated.config
    context = updated
    remove(entry => !valid(entry), failure => {
      if (muting || (failure.kind === 'chat' && updated.synthesis === false)) return true
      if (!failure.owner) return false
      const pet = updated.pets?.find(p => p.id === failure.owner)
      if (!pet) return !!updated.pets || changed
      return !pet.enabled || (failure.kind === 'chat' && stamp(updated.config, pet) !== failure.stamp)
    })
  }

  function stopFor(kind?: Failure['kind'], id?: PetId) {
    const matches = (e: Pick<Entry, 'kind' | 'owner'>) => (!kind || e.kind === kind) && (!id || e.owner === id)
    remove(matches, matches)
  }
  const stop = (id?: PetId) => stopFor(undefined, id)
  const stopChat = (id?: PetId) => stopFor('chat', id)
  const stopPreview = () => stopFor('preview')
  const stopLine = (id?: PetId) => remove(e => e.kind === 'line' && (!id || (!e.reminder && e.owner === id)))
  function interrupt() {
    recording = true
    stop()
    return () => { recording = false }
  }

  function manual(entry: Entry) {
    stopLine()
    if (entry.kind === 'preview') failures.delete(null)
    else if (entry.owner) failures.delete(entry.owner)
    waiting.push(entry)
    next()
  }

  function sample(load: () => Promise<ArrayBuffer>, label: string) {
    const entry: Entry = { kind: 'preview', key: newKey(), name: label, load, stamp: '', volume: 100 }
    if (valid(entry)) return manual(entry)
    failed(entry, '当前已静音、正在录音或无法播放语音文件。')
    publish()
  }

  // Automatic lines have no backlog. Resolve against the saved slot, never
  // a preview draft. Pick one available source before initiating any I/O.
  function line(pet: Profile, libraryId: string | undefined, item: Line, readAudio: ((token: string) => Promise<ArrayBuffer>) | undefined,
    expires = Infinity, expression?: FrozenVoice, limit?: 'recording-only') {
    const report = expression?.report
    const inline = libraryId === undefined
    if (!(expires > env.now())) return report?.('voice-expired')
    if (!context.enabled || !env.visible() || expression?.mode === 'off') return report?.('voice-muted')
    if (waiting.length || recording || active && (inline || active.entry.kind !== 'line' || !active.entry.idle || item.scene === 'idle'))
      return report?.('voice-busy')
    const saved = context.pets ? context.pets.find(p => p.id === pet.id) : inline ? undefined : pet
    if (!saved?.enabled || saved.revision !== pet.revision || saved.generation !== pet.generation) return report?.('voice-cancelled')
    const override = saved.dialogue?.voice
    const mode = override && override !== 'line' ? override : item.voice
    const resolved = resolveSpeech(context.config, saved)
    const {service,error,capabilities} = resolved
    // A recipient can play bundled recordings while synthesis is off.
    // The house uses the pet preference to mute the entire line.
    const audioOnly = context.synthesis === false && !inline && !!item.audio && !!readAudio
    if (mode === 'silent' || (inline && item.voice === 'silent') ||
        (saved.tts?.disabled && !audioOnly) || resolved.params.volume === 0)
      return report?.('voice-muted')
    const {params,changed,inRange,metrics} = adaptVoice(resolved,expression)
    const base = {
      key: newKey(), name: saved.name, owner: saved.id, standalone: context.pets ? undefined : saved,
      stamp: lineStamp(context.config, saved), volume: params.volume,
      report, idle: item.scene === 'idle', expires: Math.min(expires, env.now() + 6000),
    }
    // A confirmed inline phrase is not a library entry. Only the saved
    // system voice may say it, with no audio lookup, grant or network fallback.
    if (inline) {
      if (limit || mode === 'audio' || item.voice === 'audio' || context.synthesis === false ||
          service?.kind !== 'system' || service.serviceId !== 'system' || error || resolved.warnings.length ||
          typeof item.text !== 'string' || !item.text || item.text.trim() !== item.text || item.text.length > 280 ||
          [...item.text].length > 140 || /\p{Cc}/u.test(item.text) ||
          voiceProblem(localVoices(), params.voice, params.language)) return report?.('voice-unavailable')
      const request = { requestId: base.key, serviceId: service.serviceId, revision: service.revision, text: item.text, params }
      report?.('voice-system', { ...metrics, fallback: Number(mode === 'preferAudio') })
      waiting.push({ ...base, kind: 'line', local: true, request })
      return next()
    }
    const grant = saved.grant
    const local = service?.kind === 'system'
    // A missing interaction sound must not turn into a paid request.
    const explicit = context.api?.requireExplicitLineTts || item.stage || item.hotspot
    const allowed = local || (!!service && grant?.libraryId === libraryId && grant.serviceId === service.serviceId &&
      grant.revision === service.revision && (!changed || grant.expressive === true && inRange))
    const canSpeak = context.synthesis !== false && service && !error && (local
      ? !voiceProblem(localVoices(), params.voice, params.language)
      : !!context.api && (!explicit || mode === 'tts' || mode === 'preferTts') &&
        !!window.AudioContext && allowed)
    const audio = item.audio && window.AudioContext ? item.audio : undefined
    if (audio && readAudio && (mode === 'audio' || mode === 'preferAudio' || (mode === 'preferTts' && !canSpeak))) {
      report?.('voice-audio', mode === 'preferTts'
        ? {...metrics,adjusted:0,fallback:1,needsGrant:Number(!!service && !allowed)}
        : {fallback:0})
      waiting.push({ ...base, kind: 'line', load: () => readAudio(audio) })
    } else if (mode !== 'audio' && canSpeak && service) {
      // A still caption can release an already selected recording. It
      // cannot initiate synthesis or change the preferred source.
      if (limit === 'recording-only') return report?.('voice-unavailable')
      const request: Request = {
        requestId: base.key, serviceId: service.serviceId, revision: service.revision, text: item.text, params,
        petId: saved.id, generation: saved.generation, line: { libraryId, id: item.id },
      }
      report?.('voice-' + service.kind, {...metrics,fallback:Number(mode === 'preferAudio')})
      waiting.push({ ...base, kind: 'line', local, request, volume: capabilities.serverVolume ? 100 : params.volume })
    } else return report?.(service && !allowed && mode !== 'audio' ? 'voice-unconfirmed' : 'voice-unavailable', {...metrics,adjusted:0})
    if (active) retire(active, true)
    next()
  }

  // Only fixed local phrases, no account labels, balances or remote service.
  // Reminders never queue behind another utterance or replay after expiry.
  function remind(pet: Profile, text: string, expires: number) {
    if (waiting.length || recording || active || !context.enabled || !env.visible() ||
      context.synthesis === false || expires <= env.now()) return
    const saved = context.pets?.find(p => p.id === pet.id)
    if (!saved?.enabled || saved.revision !== pet.revision || saved.generation !== pet.generation ||
      saved.dialogue?.voice === 'silent') return
    const { service, params, error } = resolveSpeech(context.config, saved)
    if (error || service?.kind !== 'system' || !params.volume || voiceProblem(localVoices(), params.voice, params.language)) return
    const key = newKey()
    waiting.push({
      key, kind: 'line', idle: false, reminder: true, expires, local: true, name: pet.name, owner: pet.id,
      stamp: lineStamp(context.config, saved), volume: params.volume,
      request: { requestId: key, serviceId: service.serviceId, revision: service.revision, text, params },
    })
    next()
    return () => remove(e => e.key === key)
  }

  function enqueue(text: string, pet?: Profile, preview?: PreviewRequest, key?: string, sync?: SpeechSync) {
    function reject(message: string) {
      failed({ kind: preview ? 'preview' : 'chat', owner: pet?.id, stamp: preview ? '' : stamp(context.config, pet) }, message)
      publish()
    }
    if (!context.enabled || context.synthesis === false || recording || !env.visible()) return reject('当前已静音或正在录音，暂时无法朗读。')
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
    const requestId = newKey()
    const request: Request = {
      requestId, serviceId: service.serviceId, revision: service.revision, text, params,
      ...(preview
        ? { preview: structuredClone({ config: preview.config, preferences: pet?.tts, change: preview.change }) }
        : { petId: pet!.id, generation: pet!.generation, ...(pet?.chat ? {
          chatVersions: [pet.chat.generation, pet.chat.personaRevision, pet.chat.memoryRevision] as [number, number, number],
        } : {}) }),
    }
    const saved = preview && context.pets ? context.pets.find(p => p.id === pet?.id) : pet
    const entry: Entry = {
      kind: preview ? 'preview' : 'chat', sync, request, local, key: key ?? requestId, owner: pet?.id, name: pet?.name ?? service.name,
      standalone: context.pets ? undefined : pet,
      volume: capabilities.serverVolume ? 100 : params.volume,
      stamp: stamp(context.config, preview ? saved : pet, preview && service.serviceId),
    }
    if (!valid(entry) || saved?.generation !== pet?.generation) return reject('精灵或服务已变更，请重新选择。')
    manual(entry)
  }

  function read(pet: Profile, turn: Turn, sync?: SpeechSync) {
    if (turn.error || turn.stopped || !turn.reply.trim()) return
    enqueue(turn.reply, pet, undefined, JSON.stringify([pet.id, pet.generation, turn.session, turn.id]), sync)
  }
  function preview(draft: PreviewRequest) {
    enqueue(draft.text, draft.pet, draft)
  }
  return { configure, controls: { stop, stopChat, stopPreview, stopLine, interrupt, read, preview, sample, line, remind } }
}

export function useSpeech(enabled: boolean, config: TtsConfig = fallback, pets?: Profile[], api?: TtsApi, synthesis = true) {
  const voices = useLocalVoices(enabled && synthesis)
  const [view, report] = useState(idle)
  const env = useEnvironment()
  const queue = useMemo(() => playback(report, env), [env])
  useLayoutEffect(() => { queue.configure({ enabled, config, pets, api, synthesis }) }, [enabled, config, pets, api, synthesis, queue])
  useLayoutEffect(() => {
    const stop = () => queue.controls.stop()
    const hidden = () => { if (!env.visible()) stop() }
    const unwatch = env.watch(hidden)
    document.addEventListener('freeze', stop)
    window.addEventListener('pagehide', stop)
    return () => {
      unwatch()
      document.removeEventListener('freeze', stop)
      window.removeEventListener('pagehide', stop)
      queue.configure({ enabled: false, config: fallback })
    }
  }, [queue, env])

  function options(pet: Profile) {
    if (!enabled || !synthesis) return { available: false, hint: '' }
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
