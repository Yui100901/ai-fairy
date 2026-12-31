import type { Params, Request, TtsApi } from './tts'

export function localVoices() {
  try {
    return (window.speechSynthesis?.getVoices() ?? []).filter(voice => voice.localService === true)
  } catch { return [] }
}

// Preserve the original short keys even when the platform supplies a long URI.
export function voiceKey(voice: SpeechSynthesisVoice) {
  const id = voice.voiceURI || voice.name
  if (id.length <= 48 && id.trim() === id) return id
  let hash = 0
  for (const c of id) hash = Math.imul(hash, 31) + c.charCodeAt(0) | 0
  return 'local-' + (hash >>> 0).toString(16)
}

export function selectVoice(voices: SpeechSynthesisVoice[], preferred = '', language = '') {
  const local = voices.filter(v => v.localService === true)
  if (preferred) return local.find(v => voiceKey(v) === preferred || v.voiceURI === preferred)
    ?? local.find(v => v.name === preferred)
  const locale = (language || 'zh').toLowerCase().replaceAll('_', '-')
  const primary = locale.split('-')[0]
  return local.find(v => v.lang.toLowerCase().replaceAll('_', '-') === locale)
    ?? local.find(v => v.lang.toLowerCase().split(/[-_]/)[0] === primary)
    ?? local.find(v => v.default) ?? local[0]
}

export function voiceProblem(voices: SpeechSynthesisVoice[], preferred = '', language = '') {
  if (!window.SpeechSynthesisUtterance || !window.speechSynthesis?.speak) return '此环境不支持系统朗读。'
  if (selectVoice(voices, preferred, language)) return ''
  return preferred ? '本地朗读不可用，请在精灵设置中重新选择本机音色。'
    : '本地朗读不可用，请安装本机音色或选择其他语音服务。'
}

const errors = {
  ttsCancelled: '合成已取消。',
  ttsBusy: '语音服务正忙，请稍后重试。',
  ttsCredential: '语音凭据不可用，请重新设置密钥。',
  ttsTimeout: '语音合成超时，请检查服务状态。',
  ttsNetwork: '无法连接语音服务，请检查地址与网络。',
  ttsRedirect: '语音服务返回重定向，请填写最终地址。',
  ttsAuth: '语音认证失败，请检查密钥和访问权限。',
  ttsRateLimit: '语音服务已限流，请稍后再试。',
  ttsServer: '语音服务暂时不可用，请稍后再试。',
  ttsTooLarge: '请求或音频超出限制，请缩短文本或调整返回格式。',
  ttsAudio: '音频无法解码，请检查服务的 WAV 或 MP3 格式。',
  ttsAudioPath: '未找到音频，请检查响应字段路径。',
  ttsBase64: '音频没有正确编码，请检查 Base64 响应。',
  ttsInvalid: '语音服务拒绝了请求，请检查模型和参数。',
  ttsUnconfirmed: '请先确认语音服务和发送目标。',
  ttsStale: '服务或精灵配置已变更，原请求已失效。',
  ttsDisabled: '语音服务已停用，请在「对话设置 → 语音模型与朗读」中检查。',
  ttsVoice: '音色无效或缺失，请重新选择。',
  ttsTooLong: '朗读内容超出长度限制，请缩短文本。',
}

export function ttsFailure(error: unknown): string {
  return typeof error === 'string' && Object.hasOwn(errors, error)
    ? errors[error as keyof typeof errors] : '语音合成失败，请检查服务配置。'
}

export interface Events {
  current: () => boolean
  playing: () => void
  started?: () => void
  boundary?: (offset: number) => void
  finish: (error?: string) => void
  release?: (cancel: boolean) => void
}

export function speakLocal(text: string, params: Required<Params>, events: Events, waitForStart = false) {
  const voices = localVoices()
  const voice = selectVoice(voices, params.voice, params.language)
  const unavailable = voiceProblem(voices, params.voice, params.language)
  if (!voice || unavailable) return events.finish(unavailable)
  const failed = () => events.finish('本地朗读失败，请检查系统音色和语速。')
  try {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.voice = voice
    utterance.lang = params.language || voice.lang
    utterance.rate = params.speed
    utterance.pitch = params.pitch
    utterance.volume = params.volume / 100
    // speak() may only enqueue the utterance. Keep the caption deadline
    // until the system actually starts an automatic line.
    utterance.onstart = () => {
      if (!events.current()) return
      if (waitForStart) events.playing()
      events.started?.()
    }
    utterance.onboundary = e => events.boundary?.(e.charIndex)
    utterance.onend = () => events.finish()
    utterance.onerror = failed
    events.release = cancel => {
      // Some platforms signal completion during cancel or again afterward.
      utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = () => {}
      if (cancel) window.speechSynthesis.cancel()
    }
    if (!waitForStart) events.playing()
    window.speechSynthesis.speak(utterance)
  } catch { failed() }
}

export function speakRemote(api: TtsApi, request: Request, volume: number, events: Events) {
  return playAudio(() => api.synthesize(request), volume, events, () => api.cancel(request.requestId))
}

// Decode verified bytes directly, whether from the installed book, a
// temporary studio sample, or a single cancellable HTTP request.
export async function playAudio(load: () => Promise<ArrayBuffer>, volume: number, events: Events,
  cancelRequest?: () => Promise<void>) {
  let audio: AudioContext
  try { audio = new AudioContext() }
  catch { return events.finish('此环境无法播放合成音频，请检查系统音频设备。') }
  let source: AudioBufferSourceNode | undefined
  let gain: GainNode | undefined
  let pending = false
  events.release = cancel => {
    if (cancel && pending) void cancelRequest?.().catch(() => {})
    if (source) {
      source.onended = null
      try { source.stop() } catch { /* Already ended or not started. */ }
      source.disconnect()
    }
    gain?.disconnect()
    void audio.close().catch(() => {})
  }
  let reason = '无法启用声音，请检查系统播放权限。'
  try {
    if (audio.state === 'suspended') await audio.resume()
    if (!events.current()) return
    let data: ArrayBuffer
    pending = true
    try { data = await load() }
    catch (error) {
      if (events.current()) events.finish(cancelRequest ? ttsFailure(error) : '读取语音文件失败。')
      return
    } finally { pending = false }
    if (!events.current()) return
    reason = errors.ttsAudio
    const buffer = await audio.decodeAudioData(data)
    if (!events.current()) return
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) return events.finish(reason)
    reason = '无法播放合成音频，请检查音频设备。'
    gain = audio.createGain()
    gain.gain.value = volume / 100
    gain.connect(audio.destination)
    source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    source.onended = () => events.finish()
    source.start()
    events.playing()
    events.started?.()
  } catch {
    if (events.current()) events.finish(reason)
  }
}
