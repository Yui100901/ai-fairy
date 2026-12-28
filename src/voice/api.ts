import { invoke, isTauri } from '@tauri-apps/api/core'
import type { ChatRequest } from '../panels/chat/api'
import worklet from './capture.js?url&no-inline'

export const limitSeconds = 60
const rate = 16_000
type Interrupt = 'lost' | 'denied' | 'limit'

// The current native engine returns plain text. A source that actually
// reports uncertainty can require manual selection without invented scores.
export type Uncertainty = 'lowConfidence' | 'homophone'
export type Transcript = string | { text: string; uncertain?: Uncertainty }

export interface VoiceApi {
  // Abort also releases an outstanding reservation or a late permission grant.
  start(request: ChatRequest, signal: AbortSignal, interrupt: (why: Interrupt) => void):
    Promise<{ finish: () => Promise<Transcript> }>
}

function fault(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'denied'
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError') return 'lost'
    if (error.name === 'NotSupportedError') return 'unsupported'
  }
  return typeof error === 'string' ? error : 'failed'
}

export const voiceApi: VoiceApi | undefined = isTauri() ? {
  async start(request, signal, interrupt) {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
      throw 'unsupported'
    }
    let reserved = false
    let finished = false
    let stream: MediaStream | undefined
    let permission: PermissionStatus | undefined
    let context: AudioContext | undefined
    let processor: AudioWorkletNode | undefined
    let samples: DataView | undefined
    let length = 0
    const lost = () => interrupt('lost')
    const changed = () => { if (permission?.state === 'denied') interrupt('denied') }

    function stopAudio() {
      permission?.removeEventListener('change', changed)
      permission = undefined
      if (processor) {
        processor.onprocessorerror = null
        processor.port.onmessage = null
        processor.port.close()
        processor.disconnect()
        processor = undefined
      }
      for (const track of stream?.getTracks() ?? []) {
        track.removeEventListener('ended', lost)
        track.removeEventListener('mute', lost)
        track.stop()
      }
      stream = undefined
      void context?.close().catch(() => {})
      context = undefined
    }

    function dispose() {
      stopAudio()
      if (samples) new Uint8Array(samples.buffer).fill(0)
      samples = undefined
      signal.removeEventListener('abort', dispose)
      if (reserved) {
        reserved = false
        void invoke('cancel_voice', { request }).catch(() => {})
      }
    }

    function check() {
      if (signal.aborted) throw 'cancelled'
    }

    try {
      check()
      signal.addEventListener('abort', dispose, { once: true })
      await invoke('begin_voice', { request })
      reserved = true
      check()
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true }, video: false,
      })
      check()
      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState !== 'live' || track.muted) throw 'lost'
      track.addEventListener('ended', lost)
      track.addEventListener('mute', lost)
      // Some WebViews only report track events. A permission change, where
      // supported, can arrive earlier than the end of the audio track.
      void navigator.permissions?.query({ name: 'microphone' }).then(status => {
        if (!stream || signal.aborted) return
        permission = status
        status.addEventListener('change', changed)
        changed()
      }).catch(() => {})
      context = new AudioContext({ sampleRate: rate })
      if (context.sampleRate !== rate || !context.audioWorklet) throw 'unsupported'
      await Promise.all([context.audioWorklet.addModule(worklet), context.resume()])
      check()
      processor = new AudioWorkletNode(context, 'fairy-mono', {
        numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
      })
      processor.onprocessorerror = lost
      samples = new DataView(new ArrayBuffer(rate * 2 * limitSeconds))
      processor.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (!samples || finished || length === samples.byteLength) return
        for (const sample of data) {
          samples.setInt16(length, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true)
          length += 2
          if (length >= samples.byteLength) {
            interrupt('limit')
            return
          }
        }
      }
      context.createMediaStreamSource(stream).connect(processor)
    } catch (error) {
      dispose()
      throw fault(error)
    }

    return {
      async finish() {
        check()
        if (finished || !samples) throw 'cancelled'
        finished = true
        stopAudio()
        try {
          if (!length) throw 'empty'
          const pcm = new Uint8Array(samples.buffer, 0, length)
          const text = await invoke<string>('transcribe_voice', pcm, {
            headers: { 'x-fairy-id': request.requestId },
          })
          reserved = false
          check()
          return text
        } finally {
          dispose()
        }
      },
    }
  },
} : undefined
