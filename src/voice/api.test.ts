// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatRequest } from '../panels/chat/api'
import { voiceApi } from './api'

const invoke = vi.hoisted(() => vi.fn())
const listen = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/event', () => ({ listen }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))

const request: ChatRequest = {
  requestId: 'voice-1', petId: 'codex', runtime: 'codex', accountRef: null, generation: 1,
}

afterEach(() => {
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
  const port = { onmessage: null as null | ((message: { data: Float32Array }) => void), close: vi.fn() }
  vi.stubGlobal('AudioWorkletNode', class { port = port; disconnect = vi.fn() })
  const controller = new AbortController()
  const interrupt = vi.fn(() => controller.abort())
  const start = () => voiceApi!.start(request, controller.signal, interrupt)
  const samples = (...data: number[]) => port.onmessage!({ data: new Float32Array(data) })
  return { nativeInterrupt, unlisten, getUserMedia, permission, stream, track, close, port, controller, interrupt, start, samples }
}

it('checks installation before seeking permission and does not touch a device on refusal', async () => {
  const { getUserMedia, start } = hardware()
  invoke.mockRejectedValueOnce('notInstalled')
  await expect(start()).rejects.toBe('notInstalled')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('begin_voice', { request })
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
  const { start, interrupt, port } = hardware()
  await start()
  port.onmessage!({ data: new Float32Array(16_000 * 60 + 128) })
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('limit')
})

it('retires the native reservation on denial and exposes only a fixed error code', async () => {
  const { start, getUserMedia } = hardware()
  getUserMedia.mockRejectedValueOnce(new DOMException('device-name', 'NotAllowedError'))
  await expect(start()).rejects.toBe('denied')
  expect(invoke).toHaveBeenLastCalledWith('cancel_voice', { request })
})

it('can still cancel an active local transcription and rejects late results', async () => {
  const { start, samples, controller } = hardware()
  const recording = await start()
  samples(0.5)
  invoke.mockResolvedValueOnce('too late')
  const pending = recording.finish()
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
