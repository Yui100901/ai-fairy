// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatRequest } from '../panels/chat/api'
import { voiceApi } from './api'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))

const request: ChatRequest = {
  requestId: 'voice-1', petId: 'codex', runtime: 'codex', accountRef: null, generation: 1,
}

afterEach(() => {
  invoke.mockReset()
  vi.unstubAllGlobals()
})

function hardware() {
  invoke.mockResolvedValue(undefined)
  const track = Object.assign(new EventTarget(), { stop: vi.fn(), readyState: 'live' })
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
  return { getUserMedia, permission, stream, track, close, port, controller, interrupt, start, samples }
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
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke.mock.calls[1]![1]).toEqual(new Uint8Array(10))
})

it('releases a late grant immediately and never processes samples', async () => {
  const { start, controller, getUserMedia, stream, track, port } = hardware()
  let grant!: () => void
  getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve(stream) }))
  const pending = start()
  await Promise.resolve()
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
  expect(invoke.mock.calls[1]![1]).toEqual(new Uint8Array(2))
})
