import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { ChatRequest } from '../panels/chat/api'
import { watchInput } from './inputSource'
import worklet from './capture.js?url&no-inline'

declare global {
  interface Window { readonly __AI_FAIRY_VOICE_CONFIRM_HOLD__?: boolean }
}

export const limitSeconds = 60
const rate = 16_000
type Interrupt = 'capture' | 'deviceChanged' | 'lost' | 'denied' | 'limit' | 'cancelled'

// The current native engine returns plain text. A source that actually
// reports uncertainty can require manual selection without invented scores.
export type Uncertainty = 'lowConfidence' | 'homophone'
export type Transcript = string | { text: string; uncertain?: Uncertainty }

export interface VoiceApi {
  // Only Linux keeps the first gesture for the native permission dialog.
  confirmHold?: boolean
  // Abort also releases an outstanding reservation or a late permission grant.
  start(request: ChatRequest, signal: AbortSignal, interrupt: (why: Interrupt) => void,
    waitForHold?: () => Promise<void>):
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

async function openMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true }, video: false,
    })
  } catch (error) {
    // WebKitGTK can report zero inputs as a non-DOMException with no constraint.
    if (error && typeof error === 'object' && 'name' in error && error.name === 'OverconstrainedError') throw 'lost'
    throw error
  }
}

export const voiceApi: VoiceApi | undefined = isTauri() ? {
  confirmHold: window.__AI_FAIRY_VOICE_CONFIRM_HOLD__ === true,
  async start(request, signal, interrupt, waitForHold) {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
      throw 'unsupported'
    }
    let reserved = false
    let pending = false
    let finished = false
    let unsubscribe: UnlistenFn | undefined
    let stream: MediaStream | undefined
    let input: ReturnType<typeof watchInput> | undefined
    let permission: PermissionStatus | undefined
    let context: AudioContext | undefined
    let processor: AudioWorkletNode | undefined
    const id = request.requestId
    let samples: Uint8Array<ArrayBuffer> | undefined
    let seq = 0
    let tail = false
    let complete = false
    let waiting: { resolve(): void; reject(reason: string): void; timer: number; deadline: number } | undefined
    let length = 0
    const lost = () => interrupt('lost')
    let granted = false
    // Some engines revert a revoked live grant to "prompt". A one-shot
    // grant can also expire normally when we stop the track for transcription.
    const revoked = () => permission?.state === 'denied' ||
      (!!stream && granted && permission?.state === 'prompt')
    const changed = () => {
      if (revoked()) interrupt('denied')
      else if (permission?.state === 'granted') granted = true
    }

    function stopDevice() {
      const tracks = stream?.getTracks() ?? []
      stream = undefined
      for (const track of tracks) {
        track.removeEventListener('ended', lost)
        track.removeEventListener('mute', lost)
        track.stop()
      }
    }

    function closeProcessor() {
      if (waiting) {
        window.clearTimeout(waiting.timer)
        waiting.reject('cancelled')
        waiting = undefined
      }
      if (processor) {
        const { port } = processor
        processor.onprocessorerror = null
        port.onmessage = null
        port.onmessageerror = null
        if (!complete) {
          try { port.postMessage({ kind: 'cancel', id }) } catch { /* port already unavailable */ }
        }
        port.close()
        processor.disconnect()
        processor = undefined
      }
      void context?.close().catch(() => {})
      context = undefined
    }

    function dispose() {
      // Keep revocation listeners alive through transcription, even though
      // releasing the button immediately closes the microphone itself.
      unsubscribe?.()
      unsubscribe = undefined
      permission?.removeEventListener('change', changed)
      permission = undefined
      input?.dispose()
      input = undefined
      stopDevice()
      closeProcessor()
      samples?.fill(0)
      samples = undefined
      signal.removeEventListener('abort', dispose)
      if (reserved || (pending && signal.aborted)) {
        reserved = false
        void invoke('cancel_voice', { request }).catch(() => {})
      }
    }

    function incomplete() {
      if (!samples) return
      waiting?.reject('capture')
      interrupt('capture')
      dispose()
    }

    // Transfer ownership back after one bounded copy. The stream is valid
    // only if every sequence number and the final sample count agree.
    function receive({ data }: MessageEvent) {
      const pcm = data?.pcm
      if (!samples || !processor || complete || data?.id !== id || data.seq !== seq) {
        if (pcm instanceof ArrayBuffer) new Uint8Array(pcm).fill(0)
        return incomplete()
      }
      if (data.kind === 'block' && pcm instanceof ArrayBuffer) {
        const block = new Uint8Array(pcm)
        if (!block.length || block.length % 2 || block.length > 2048 || tail || length + block.length > samples.length) {
          block.fill(0)
          return incomplete()
        }
        samples.set(block, length)
        length += block.length
        tail = block.length !== 2048
        block.fill(0)
        seq++
        if (!tail) {
          try { processor.port.postMessage({ kind: 'recycle', id, seq: data.seq, pcm }, [pcm]) }
          catch { incomplete() }
        }
        return
      }
      if (data.kind !== 'done' || data.samples !== length / 2 ||
          (waiting && performance.now() >= waiting.deadline) ||
          (!finished && length !== samples.length)) return incomplete()
      complete = true
      if (waiting) {
        window.clearTimeout(waiting.timer)
        waiting.resolve()
        waiting = undefined
      }
      if (length === samples.length) interrupt('limit')
    }

    function drain() {
      return new Promise<void>((resolve, reject) => {
        const timeout = 1000
        waiting = { resolve, reject, timer: window.setTimeout(incomplete, timeout), deadline: performance.now() + timeout }
        try { processor!.port.postMessage({ kind: 'finish', id }) }
        catch { incomplete() }
      })
    }

    function check() {
      if (signal.aborted) throw 'cancelled'
      if (revoked()) throw 'denied'
      // Device events can be queued behind a pointer release.
      if (stream) {
        const track = stream.getAudioTracks()[0]
        if (!track || track.readyState !== 'live' || track.muted || track.enabled === false) throw 'lost'
      }
    }

    try {
      check()
      signal.addEventListener('abort', dispose, { once: true })
      unsubscribe = await listen<string>('voice-interrupted', ({ payload }) => {
        if (payload === request.requestId && !signal.aborted) interrupt('cancelled')
      })
      check()
      const begin = (afterConsent: boolean) => invoke<boolean>('begin_voice', { request, afterConsent })
      pending = true
      const approved = await begin(false)
      pending = false
      reserved = true
      check()
      if (approved) {
        if (!waitForHold) throw 'cancelled'
        await waitForHold()
        check()
        if (await begin(true)) throw 'stale'
        check()
      }
      stream = await openMicrophone()
      check()
      const track = stream.getAudioTracks()[0]!
      track.addEventListener('ended', lost)
      track.addEventListener('mute', lost)
      // Only the Linux one-shot path requires an identifiable input. Other
      // engines may hide the device list as soon as a single-use grant ends.
      if (approved) {
        input = watchInput(track, () => interrupt('deviceChanged'))
        const present = await input.verify()
        check()
        if (!present) throw 'lost'
      }
      // Some WebViews only report track events. A permission change, where
      // supported, can arrive earlier than the end of the audio track.
      void navigator.permissions?.query({ name: 'microphone' }).then(status => {
        if (!unsubscribe || signal.aborted) return
        permission = status
        status.addEventListener('change', changed)
        changed()
      }).catch(() => {})
      context = new AudioContext({ sampleRate: rate })
      if (context.sampleRate !== rate || !context.audioWorklet) throw 'unsupported'
      await Promise.all([context.audioWorklet.addModule(worklet), context.resume()])
      check()
      await invoke('arm_voice', { request })
      check()
      processor = new AudioWorkletNode(context, 'fairy-mono', {
        processorOptions: { id }, numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
      })
      processor.onprocessorerror = lost
      samples = new Uint8Array(rate * 2 * limitSeconds)
      processor.port.onmessage = receive
      processor.port.onmessageerror = incomplete
      context.createMediaStreamSource(stream).connect(processor)
    } catch (error) {
      dispose()
      throw fault(error)
    }

    return {
      async finish() {
        if (finished || !samples) throw 'cancelled'
        finished = true
        try {
          check()
          // A devicechange can arrive later than pointerup. Start the final
          // check while the grant is live but never wait before stopping it.
          const present = input?.finish()
          stopDevice()
          if (!complete) await drain()
          const confirmed = present ? await present : true
          check()
          if (!confirmed) throw 'lost'
          input?.dispose()
          input = undefined
          if (!complete || !samples) throw 'cancelled'
          closeProcessor()
          if (!length) throw 'empty'
          const pcm = samples.subarray(0, length)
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
