// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatRequest } from '../panels/chat/api'
import { voiceApi } from './api'
import { voiceProcessor, type Packet } from '../../tests/support/voiceProcessor'

const invoke = vi.hoisted(() => vi.fn())
const listen = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/event', () => ({ listen }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))

const request: ChatRequest = {
  requestId: 'voice-1', petId: 'codex', runtime: 'codex', accountRef: null, generation: 1,
}

afterEach(() => {
  vi.useRealTimers()
  invoke.mockReset()
  listen.mockReset()
  vi.unstubAllGlobals()
})

function hardware() {
  invoke.mockResolvedValue(undefined)
  const unlisten = vi.fn()
  listen.mockResolvedValue(unlisten)
  const nativeInterrupt = (payload: string) => listen.mock.calls[0]![1]({ payload })
  const track = Object.assign(new EventTarget(), { stop: vi.fn(), readyState: 'live', muted: false })
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const permission = Object.assign(new EventTarget(), { state: 'granted' })
  const getUserMedia = vi.fn(async () => stream)
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia }, permissions: { query: async () => permission },
  })
  const close = vi.fn(async () => {})
  const addModule = vi.fn(async () => {})
  vi.stubGlobal('AudioContext', class {
    constructor(readonly options: AudioContextOptions) {}
    get sampleRate() { return this.options.sampleRate }
    audioWorklet = { addModule }
    resume = async () => {}
    close = close
    createMediaStreamSource = () => ({ connect: vi.fn() })
  })
  let worklet!: ReturnType<typeof voiceProcessor>
  const queue: Packet[] = []
  const port = {
    pause: false, close: vi.fn(),
    postMessage: (data: unknown) => worklet.control(data),
    onmessage: null as null | ((message: { data: Packet }) => void),
    flush: () => { for (const data of queue.splice(0)) port.onmessage?.({ data }) },
  }
  vi.stubGlobal('AudioWorkletNode', class {
    port = port
    disconnect = vi.fn()
    constructor(_: unknown, __: string, { processorOptions }: { processorOptions: { id: string } }) {
      worklet = voiceProcessor(processorOptions.id, data => {
        queue.push(data)
        if (!port.pause) port.flush()
      })
    }
  })
  const controller = new AbortController()
  const interrupt = vi.fn((reason: string) => { if (reason !== 'limit') controller.abort() })
  const start = (target = request) => voiceApi!.start(target, controller.signal, interrupt)
  const process = (input: Float32Array) => worklet.process(input)
  const samples = (...data: number[]) => process(new Float32Array(data))
  return { nativeInterrupt, unlisten, getUserMedia, permission, stream, track, close, port, controller, interrupt,
    start, samples, process }
}

it('checks installation before seeking permission and does not touch a device on refusal', async () => {
  const { getUserMedia, start } = hardware()
  invoke.mockRejectedValueOnce('notInstalled')
  await expect(start()).rejects.toBe('notInstalled')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('begin_voice', { request, afterConsent: false })
  expect(getUserMedia).not.toHaveBeenCalled()
})

it('sends raw bounded PCM16LE only after stopping tracks, then wipes the in-memory buffer', async () => {
  const { track, close, port, start, samples } = hardware()
  const recording = await start()
  samples(-2, -0.5, 0, 0.5, 2)
  invoke.mockImplementationOnce(async (command, data, options) => {
    expect(command).toBe('transcribe_voice')
    expect(options).toEqual({ headers: { 'x-fairy-id': request.requestId } })
    expect(track.stop).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(data).toBeInstanceOf(Uint8Array)
    expect(Array.from(data)).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127])
    return '文字'
  })
  await expect(recording.finish()).resolves.toBe('文字')
  await expect(recording.finish()).rejects.toBe('cancelled')
  expect(port.close).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenNthCalledWith(2, 'arm_voice', { request })
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(invoke.mock.calls[2]![1]).toEqual(new Uint8Array(10))
})

it('releases a late grant immediately and never processes samples', async () => {
  const { start, controller, getUserMedia, stream, track, port } = hardware()
  let grant!: () => void
  getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve(stream) }))
  const pending = start()
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
  controller.abort()
  grant()
  await expect(pending).rejects.toBe('cancelled')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(port.onmessage).toBeNull()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'cancel_voice'])
})

it.each(['ended', 'mute', 'permission'])('drops capture on %s and releases the native lock', async event => {
  const { start, permission, track, close, interrupt } = hardware()
  const recording = await start()
  if (event === 'permission') {
    permission.state = 'denied'
    permission.dispatchEvent(new Event('change'))
  } else track.dispatchEvent(new Event(event))
  expect(interrupt).toHaveBeenCalledExactlyOnceWith(event === 'permission' ? 'denied' : 'lost')
  expect(close).toHaveBeenCalledOnce()
  expect(track.stop).toHaveBeenCalledOnce()
  await expect(recording.finish()).rejects.toBe('cancelled')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('limits a stream to exactly one minute, even without timer delivery', async () => {
  const { start, interrupt, process, track } = hardware()
  const capture = await start()
  process(new Float32Array(16_000 * 60 + 128))
  await capture.finish()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(invoke.mock.calls[2]![1].byteLength).toBe(1_920_000)
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('limit')
})

it('retires the native reservation on denial and exposes only a fixed error code', async () => {
  const { start, getUserMedia } = hardware()
  getUserMedia.mockRejectedValueOnce(new DOMException('device-name', 'NotAllowedError'))
  await expect(start()).rejects.toBe('denied')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it.each([
  new DOMException('device-name', 'OverconstrainedError'),
  { name: 'OverconstrainedError', message: 'device-name', constraint: '' },
])('reports an unavailable input even when WebKit does not return a DOMException (%#)', async error => {
  const { start, getUserMedia, unlisten, port } = hardware()
  getUserMedia.mockRejectedValueOnce(error)
  await expect(start()).rejects.toBe('lost')
  expect(unlisten).toHaveBeenCalledOnce()
  expect(port.onmessage).toBeNull()
  expect(invoke.mock.calls).toEqual([['begin_voice', { request, afterConsent: false }], ['cancel_voice', { request }]])
})

it('does not reclassify unrelated failures as missing input', async () => {
  const { start, getUserMedia } = hardware()
  invoke.mockRejectedValueOnce({ name: 'OverconstrainedError' })
  await expect(start()).rejects.toBe('failed')
  expect(getUserMedia).not.toHaveBeenCalled()
  getUserMedia.mockRejectedValueOnce({ name: 'UnknownError', message: 'device-name' })
  await expect(start()).rejects.toBe('failed')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('can still cancel an active local transcription and rejects late results', async () => {
  const { start, samples, controller } = hardware()
  const recording = await start()
  samples(0.5)
  invoke.mockResolvedValueOnce('too late')
  const pending = recording.finish()
  await Promise.resolve()
  controller.abort()
  await expect(pending).rejects.toBe('cancelled')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
  expect(invoke.mock.calls[2]![1]).toEqual(new Uint8Array(2))
})

it('unsubscribes a late native listener without starting a new reservation', async () => {
  const { start, controller, getUserMedia, unlisten } = hardware()
  listen.mockResolvedValueOnce(unlisten)
  const result = start()
  controller.abort()
  await expect(result).rejects.toBe('cancelled')
  expect(unlisten).toHaveBeenCalledOnce()
  expect(invoke).not.toHaveBeenCalled()
  expect(getUserMedia).not.toHaveBeenCalled()
})

it('only reacts to the matching native lock event and releases all capture resources', async () => {
  const { start, nativeInterrupt, interrupt, unlisten, track, port } = hardware()
  const capture = await start()
  nativeInterrupt('wrong-request')
  expect(interrupt).not.toHaveBeenCalled()
  nativeInterrupt(request.requestId)
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('cancelled')
  expect(unlisten).toHaveBeenCalledOnce()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(port.close).toHaveBeenCalledOnce()
  await expect(capture.finish()).rejects.toBe('cancelled')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('refuses capture if the grant lost focus or the binding changed before arming', async () => {
  const { start, track, port } = hardware()
  invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce('stale')
  await expect(start()).rejects.toBe('stale')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(port.onmessage).toBeNull()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'arm_voice', 'cancel_voice'])
})

it.each(['ended', 'mute', 'permission'])('rechecks %s at release before queued device events', async reason => {
  const { start, track, permission, samples, unlisten } = hardware()
  const capture = await start()
  samples(0.5)
  if (reason === 'ended') track.readyState = 'ended'
  else if (reason === 'mute') track.muted = true
  else permission.state = 'denied'
  await expect(capture.finish()).rejects.toBe(reason === 'permission' ? 'denied' : 'lost')
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain('transcribe_voice')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
  expect(track.stop).toHaveBeenCalledOnce()
  expect(unlisten).toHaveBeenCalledOnce()
})

it.each(['permission', 'lock'])('cancels a pending transcription on %s after the track was stopped', async event => {
  const { start, samples, permission, nativeInterrupt, track, unlisten, interrupt } = hardware()
  const capture = await start()
  samples(0.5)
  invoke.mockResolvedValueOnce('must not be delivered')
  const result = capture.finish()
  await Promise.resolve()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(unlisten).not.toHaveBeenCalled()
  if (event === 'lock') nativeInterrupt(request.requestId)
  else {
    permission.state = 'denied'
    permission.dispatchEvent(new Event('change'))
  }
  await expect(result).rejects.toBe('cancelled')
  expect(interrupt).toHaveBeenCalledExactlyOnceWith(event === 'lock' ? 'cancelled' : 'denied')
  expect(unlisten).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
  expect(invoke.mock.calls[2]![1]).toEqual(new Uint8Array(2))
})

it('treats revocation to prompt as a loss during recording but allows a spent one-shot grant', async () => {
  const live = hardware()
  await live.start()
  live.permission.state = 'prompt'
  live.permission.dispatchEvent(new Event('change'))
  expect(live.interrupt).toHaveBeenCalledExactlyOnceWith('denied')
  expect(live.track.stop).toHaveBeenCalledOnce()

  const oneShot = hardware()
  const recording = await oneShot.start()
  oneShot.samples(0.5)
  invoke.mockResolvedValueOnce('草稿')
  const pending = recording.finish()
  oneShot.permission.state = 'prompt'
  oneShot.permission.dispatchEvent(new Event('change'))
  await expect(pending).resolves.toBe('草稿')
  expect(oneShot.interrupt).not.toHaveBeenCalled()
})

it('stops immediately but drains the in-flight full block and short tail once', async () => {
  const { start, process, port, close, track } = hardware()
  const capture = await start()
  port.pause = true
  process(new Float32Array(1025).fill(0.5))
  const result = capture.finish()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledTimes(2)
  await expect(capture.finish()).rejects.toBe('cancelled')
  invoke.mockImplementationOnce(async (name, data) => {
    expect(name).toBe('transcribe_voice')
    expect(close).toHaveBeenCalledOnce()
    expect(data.byteLength).toBe(2050)
    expect([...data.slice(-2)]).toEqual([0, 64])
    return '完整'
  })
  port.flush()
  await expect(result).resolves.toBe('完整')
  expect(invoke).toHaveBeenCalledTimes(3)
})

it.each(['timeout', 'cancel', 'denied', 'consumer stall'])('rejects pending audio on %s', async mode => {
  vi.useFakeTimers()
  const { start, process, port, close, controller, permission, interrupt } = hardware()
  const capture = await start()
  port.pause = true
  process(new Float32Array(mode === 'consumer stall' ? 8193 : 1))
  const result = capture.finish()
  if (mode === 'timeout') vi.advanceTimersByTime(1000)
  if (mode === 'cancel') controller.abort()
  if (mode === 'denied') {
    permission.state = 'denied'
    permission.dispatchEvent(new Event('change'))
  }
  port.flush()
  await expect(result).rejects.toBe(mode === 'timeout' || mode === 'consumer stall' ? 'capture' : 'cancelled')
  if (mode === 'consumer stall') expect(interrupt).toHaveBeenCalledExactlyOnceWith('capture')
  expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'arm_voice', 'cancel_voice'])
})

it.each(['wrong id', 'missing', 'duplicate', 'long', 'unaligned', 'after tail', 'wrong count'])(
  'rejects an invalid capture sequence (%s)', async fault => {
    const { start, port } = hardware()
    const capture = await start()
    port.pause = true
    const result = capture.finish()
    const block = (seq: number, size: number) => port.onmessage!({ data: {
      id: fault === 'wrong id' ? 'other' : request.requestId, kind: 'block', seq, pcm: new ArrayBuffer(size),
    } })
    block(fault === 'missing' ? 1 : 0, fault === 'long' ? 2050 : fault === 'unaligned' ? 3 :
      fault === 'after tail' ? 2 : 2048)
    if (fault === 'duplicate') block(0, 2048)
    if (fault === 'after tail') block(1, 2)
    if (fault === 'wrong count') port.onmessage!({ data: { id: request.requestId, kind: 'done', seq: 1, samples: 1 } })
    await expect(result).rejects.toBe('capture')
    expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'arm_voice', 'cancel_voice'])
  })

it('never delivers cancelled audio to a later recipient', async () => {
  const first = hardware()
  await first.start()
  first.port.pause = true
  first.process(new Float32Array(1025).fill(1))
  first.controller.abort()
  const next = hardware()
  const recording = await next.start({ ...request, requestId: 'voice-2', petId: 'antigravity' })
  first.port.flush()
  next.samples(-0.5)
  invoke.mockImplementationOnce(async (_, data, options) => {
    expect([...data]).toEqual([0, 192])
    expect(options.headers['x-fairy-id']).toBe('voice-2')
    return '独立'
  })
  await expect(recording.finish()).resolves.toBe('独立')
})

it('never invokes transcription for an empty turn', async () => {
  const { start, track, close } = hardware()
  const recording = await start()
  await expect(recording.finish()).rejects.toBe('empty')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'arm_voice', 'cancel_voice'])
})

it('releases all resources if the worklet port fails', async () => {
  const { start, port, process, track, close, interrupt } = hardware()
  const recording = await start()
  port.postMessage = () => { throw new Error() }
  process(new Float32Array(1024))
  await expect(recording.finish()).rejects.toBe('cancelled')
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('capture')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['begin_voice', 'arm_voice', 'cancel_voice'])
})

it('waits for explicit one-time consent and a fresh hold before requesting a track', async () => {
  const { controller, interrupt, getUserMedia, track } = routedMicrophone()
  invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  let resume!: () => void
  const hold = vi.fn(() => new Promise<void>(resolve => { resume = resolve }))
  const pending = voiceApi!.start(request, controller.signal, interrupt, hold)
  await vi.waitFor(() => expect(hold).toHaveBeenCalledOnce())
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('begin_voice', { request, afterConsent: false })
  resume()
  await pending
  expect(invoke.mock.calls[1]).toEqual(['begin_voice', { request, afterConsent: true }])
  expect(getUserMedia).toHaveBeenCalledOnce()
  controller.abort()
  expect(track.stop).toHaveBeenCalledOnce()
})

it('never opens a device when a stale second hold fails the native check', async () => {
  const { controller, interrupt, getUserMedia } = hardware()
  invoke.mockResolvedValueOnce(true).mockRejectedValueOnce('stale')
  await expect(voiceApi!.start(request, controller.signal, interrupt, async () => {})).rejects.toBe('stale')
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('closes an outstanding native prompt and ignores late approval on cancellation', async () => {
  const { controller, interrupt, getUserMedia } = hardware()
  let answer!: (value: boolean) => void
  invoke.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  const hold = vi.fn(async () => {})
  const pending = voiceApi!.start(request, controller.signal, interrupt, hold)
  await vi.waitFor(() => expect(answer).toBeDefined())
  controller.abort()
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
  answer(true)
  await expect(pending).rejects.toBe('cancelled')
  expect(hold).not.toHaveBeenCalled()
  expect(getUserMedia).not.toHaveBeenCalled()
})

it('keeps a refused dialog distinct from system denial after a fresh hold', async () => {
  const { controller, interrupt, getUserMedia } = hardware()
  const hold = vi.fn(async () => {})
  invoke.mockRejectedValueOnce('declined')
  await expect(voiceApi!.start(request, controller.signal, interrupt, hold)).rejects.toBe('declined')
  expect(hold).not.toHaveBeenCalled()
  expect(getUserMedia).not.toHaveBeenCalled()
  invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  getUserMedia.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  await expect(voiceApi!.start(request, controller.signal, interrupt, hold)).rejects.toBe('denied')
  expect(hold).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('uses the host prompt mode even when WebKit reports an unrelated platform', async () => {
  vi.resetModules()
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  vi.stubGlobal('__AI_FAIRY_VOICE_CONFIRM_HOLD__', true)
  expect((await import('./api')).voiceApi?.confirmHold).toBe(true)
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.stubGlobal('navigator', { platform: 'Linux x86_64' })
  expect((await import('./api')).voiceApi?.confirmHold).toBe(false)
})

function routedMicrophone() {
  const h = hardware()
  const input = { kind: 'audioinput', deviceId: 'original' }
  const alternative = { kind: 'audioinput', deviceId: 'alternative' }
  const output = { kind: 'audiooutput', deviceId: 'original' }
  const enumerate = vi.fn(async () => [input])
  const devices = Object.assign(new EventTarget(), {
    getUserMedia: h.getUserMedia, enumerateDevices: enumerate,
  })
  const settings = vi.fn(() => ({ deviceId: input.deviceId }))
  Object.assign(h.track, { getSettings: settings })
  Object.assign(navigator, { mediaDevices: devices })
  const changed = () => devices.dispatchEvent(new Event('devicechange'))
  function start() {
    invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    return voiceApi!.start(request, h.controller.signal, h.interrupt, async () => {})
  }
  return { ...h, start, changed, input, alternative, output, enumerate, settings }
}

it('drops a live microphone when only a monitor or replacement input remains', async () => {
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.25)
  h.enumerate.mockResolvedValue([h.output, h.alternative])
  h.changed()
  expect(h.interrupt).toHaveBeenCalledExactlyOnceWith('deviceChanged')
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(h.close).toHaveBeenCalledOnce()
  await expect(recording.finish()).rejects.toBe('cancelled')
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['begin_voice', 'begin_voice', 'arm_voice', 'cancel_voice'])
})

it('rechecks the original input before transcription even when devicechange is late', async () => {
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.25)
  h.enumerate.mockResolvedValue([])
  const done = recording.finish()
  expect(h.track.stop).toHaveBeenCalledOnce()
  await expect(done).rejects.toBe('lost')
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['begin_voice', 'begin_voice', 'arm_voice', 'cancel_voice'])
})

it('does not start recording with an already missing input', async () => {
  const h = routedMicrophone()
  h.enumerate.mockResolvedValue([h.alternative])
  await expect(h.start()).rejects.toBe('lost')
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['begin_voice', 'begin_voice', 'cancel_voice'])
})

it.each(['same ID', 'additional device'])('stops on devicechange even if the original input is listed: %s', async mode => {
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.25)
  if (mode === 'additional device') h.enumerate.mockResolvedValue([h.input, h.alternative, h.output])
  for (let i = 0; i < 30; i++) h.changed()
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(h.interrupt).toHaveBeenCalledExactlyOnceWith('deviceChanged')
  expect(h.enumerate).toHaveBeenCalledOnce()
  await expect(recording.finish()).rejects.toBe('cancelled')
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('transcribe_voice')
})

it('stops the device on release and transcribes once after a quiet check', async () => {
  vi.useFakeTimers()
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.25)
  invoke.mockResolvedValueOnce('草稿')
  const pending = recording.finish()
  expect(h.track.stop).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(999)
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('transcribe_voice')
  await vi.advanceTimersByTimeAsync(1)
  await expect(pending).resolves.toBe('草稿')
  h.changed()
  expect(h.interrupt).not.toHaveBeenCalled()
  expect(h.enumerate).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('drops audio on a queued devicechange after release even if the old ID is still listed', async () => {
  vi.useFakeTimers()
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.25)
  const pending = recording.finish()
  expect(h.track.stop).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(600)
  h.changed()
  await expect(pending).rejects.toBe('cancelled')
  expect(h.interrupt).toHaveBeenCalledExactlyOnceWith('deviceChanged')
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('transcribe_voice')
  expect(vi.getTimerCount()).toBe(0)
})

it('closes the input on stalled route checks and ignores late replies after abort', async () => {
  vi.useFakeTimers()
  const h = routedMicrophone()
  let reply!: (devices: typeof h.input[]) => void
  h.enumerate.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const pending = expect(h.start()).rejects.toBe('lost')
  await vi.advanceTimersByTimeAsync(1001)
  await pending
  expect(h.track.stop).toHaveBeenCalledOnce()
  reply([h.input])
  await vi.advanceTimersByTimeAsync(1)
  expect(h.interrupt).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not acquire a Linux recording when WebKit provides no stable input identity', async () => {
  const h = routedMicrophone()
  h.settings.mockReturnValue({ deviceId: '' })
  await expect(h.start()).rejects.toBe('unsupported')
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(h.enumerate).not.toHaveBeenCalled()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('arm_voice')
})

it.each(['denied', 'track switched'])('discards PCM when the final route check fails: %s', async change => {
  const h = routedMicrophone()
  const recording = await h.start()
  h.samples(0.75)
  if (change === 'denied') h.enumerate.mockRejectedValueOnce(new Error('device metadata'))
  else h.settings.mockReturnValue({ deviceId: h.alternative.deviceId })
  await expect(recording.finish()).rejects.toBe('lost')
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('transcribe_voice')
})

it('does not let a cancelled enumeration interrupt a later recording', async () => {
  vi.useFakeTimers()
  const first = routedMicrophone()
  const current = await first.start()
  first.samples(0.5)
  let reply!: (entries: typeof first.input[]) => void
  first.enumerate.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const pending = current.finish()
  first.controller.abort()
  await expect(pending).rejects.toBe('cancelled')
  const next = routedMicrophone()
  const recording = await next.start()
  reply([])
  first.changed()
  next.samples(0.5)
  invoke.mockResolvedValueOnce('下一次')
  const done = recording.finish()
  await vi.advanceTimersByTimeAsync(1000)
  await expect(done).resolves.toBe('下一次')
  expect(first.enumerate).toHaveBeenCalledTimes(2)
  expect(first.interrupt).not.toHaveBeenCalled()
  expect(next.interrupt).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects a late identity response even when the event loop delays the timeout callback', async () => {
  const h = routedMicrophone()
  let elapsed = 0
  vi.stubGlobal('performance', { now: () => elapsed })
  h.enumerate.mockImplementationOnce(async () => { elapsed = 1001; return [h.input] })
  await expect(h.start()).rejects.toBe('lost')
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('arm_voice')
})

it.each(['initial', 'change', 'release'])('drops ambiguous Linux input IDs at %s', async phase => {
  const h = routedMicrophone()
  const duplicates = [h.input, { ...h.input }]
  if (phase === 'initial') {
    h.enumerate.mockResolvedValue(duplicates)
    await expect(h.start()).rejects.toBe('lost')
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('arm_voice')
  } else {
    const recording = await h.start()
    h.samples(0.25)
    h.enumerate.mockResolvedValue(duplicates)
    if (phase === 'change') {
      h.changed()
      expect(h.interrupt).toHaveBeenCalledExactlyOnceWith('deviceChanged')
      await expect(recording.finish()).rejects.toBe('cancelled')
    } else {
      await expect(recording.finish()).rejects.toBe('lost')
    }
  }
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('transcribe_voice')
})

it('does not arm after a change during the initial identity check', async () => {
  const h = routedMicrophone()
  let reply!: (entries: typeof h.input[]) => void
  h.enumerate.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const pending = h.start()
  await vi.waitFor(() => expect(h.enumerate).toHaveBeenCalledOnce())
  h.changed()
  await expect(pending).rejects.toBe('cancelled')
  reply([h.input])
  expect(h.track.stop).toHaveBeenCalledOnce()
  expect(h.interrupt).toHaveBeenCalledExactlyOnceWith('deviceChanged')
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('arm_voice')
})
