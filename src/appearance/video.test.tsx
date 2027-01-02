// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { getFrame } from './frame'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WardrobeFrame } from './Fairy'
const builtin = vi.hoisted(() => vi.fn())
vi.mock('./drawFairy', () => ({ drawFairy: builtin }))

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  invoke.mockReset()
})

function fixture(id: string, audio = true, reduced = false, listen = true) {
  builtin.mockClear()
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: reduced }))
  const urls = new Set<string>()
  const api = {
    createObjectURL(blob: Blob) { urls.add(blob.type); return blob.type },
    revokeObjectURL(url: string) { urls.delete(url) },
  }
  vi.stubGlobal('URL', api)
  const videos: HTMLVideoElement[] = []
  const sounds: HTMLAudioElement[] = []
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this instanceof HTMLVideoElement && this.hasAttribute('src')) {
      Object.defineProperties(this, {
        videoWidth: { value: 80 }, videoHeight: { value: 40 },
        paused: { value: false, configurable: true },
      })
      videos.push(this)
    }
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    if (this instanceof HTMLAudioElement) {
      sounds.push(this)
      if (id === 'broken-audio') throw new Error()
      this.dispatchEvent(new Event('playing'))
    }
  })
  const poster = { width: 30, height: 30, close: vi.fn() }
  vi.stubGlobal('createImageBitmap', vi.fn(async () => poster))
  const draw = vi.fn()
  const sample = vi.fn(() => ({ data: Uint8ClampedArray.of(0, 0, 0, 0, 23, 84, 18, 255) }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { clearRect: vi.fn(), drawImage: this.isConnected ? draw : vi.fn(), getImageData: sample } as unknown as CanvasRenderingContext2D
  })
  const notice = vi.fn()
  const requests: boolean[] = []
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      resolvedAction: args.action, posterAvailable: true, idleStillId: 2,
      regions: [{ id: 'body', x: 0, y: .1, width: 1, height: .8 }],
      candidates: [{ assetId: 7, kind: 'video', hasPoster: true, hasAudio: audio }],
    }
    if (name === 'read_pack_still') return testPng('poster')
    if (name !== 'read_pack_media' || args.assetId !== 7) throw new Error()
    requests.push(args.audio)
    return new ArrayBuffer(12)
  })
  const frame = (packId = id, action = 'idle', hearing = listen) => <WardrobeFrame size={88} packId={packId}
    action={action} listen={hearing} onNotice={notice} />
  const view = render(frame())
  return {
    view, urls, videos, sounds, pause, draw, sample, requests, poster, notice,
    change(packId = id, action = 'idle', hearing = listen) { view.rerender(frame(packId, action, hearing)) },
    load() { videos.at(-1)!.dispatchEvent(new Event('loadeddata')) },
    hide(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

it('marks only temporary video progress and successful muted playback as informational', async () => {
  const f = fixture('portrait', true, false, false)
  await advance()
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('首帧'), 'loading')
  f.load()
  await advance(200)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('静音'), 'ready')
  f.sample.mockReturnValue({ data: Uint8ClampedArray.of(0, 0, 0, 255) })
  await advance(150)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('静态图'))
})

it.each(['hold', 'once', 'loop'])('keeps a cropped video in its source interval (%s)', async mode => {
  const f = fixture('crop-' + mode, false, false, false)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (name, args) => {
    const result = await original(name, args)
    if (name === 'resolve_pack_action') result.candidates[0].cut = { inMs: 400, outMs: 1100, mode, markers: [] }
    return result
  })
  f.change('cut-' + mode, 'picnic:bite')
  await advance()
  f.load()
  const video = f.videos.at(-1)!
  expect(video.currentTime).toBe(.4)
  expect(f.draw.mock.calls.every(([frame]) => frame === f.poster)).toBe(true)
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  const before = f.draw.mock.calls.length
  video.currentTime = 1.1
  video.dispatchEvent(new Event('timeupdate'))
  await advance(100)
  if (mode === 'loop') {
    expect(video.currentTime).toBe(.4)
    expect(video.hasAttribute('src')).toBe(true)
  } else {
    expect(video.hasAttribute('src')).toBe(false)
    expect(f.draw.mock.calls.length - before).toBe(mode === 'hold' ? 0 : 1)
    expect(f.urls.size).toBe(0)
  }
  f.view.unmount()
  expect(video.onseeked).toBeNull()
  expect(video.ontimeupdate).toBeNull()
  expect(f.urls.size).toBe(0)
})

it('A23 never paints opaque pixels, caches a rejection per engine and retries after an engine change', async () => {
  const f = fixture('opaque')
  await advance()
  f.sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 255) })
  f.load()
  await advance()
  expect(f.draw.mock.calls.map(([source]) => source)).toEqual([f.poster])
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('透明通道'))
  expect(f.urls.size).toBe(0)
  f.change('opaque', 'playing')
  await advance()
  expect(f.requests).toEqual([false])
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('updated-engine')
  f.change()
  await advance()
  expect(f.requests).toEqual([false, false])
})

it.each(['error', 'timeout'])('A23 keeps the local photo on first-frame %s', async reason => {
  const f = fixture(reason)
  await advance()
  const canvas = f.view.container.querySelector('canvas')!
  expect(getFrame(canvas)?.placeholder).toBe(true)
  if (reason === 'error') f.videos[0]!.dispatchEvent(new Event('error'))
  await advance(5100)
  expect(getFrame(canvas)).toMatchObject({ placeholder: false, fallback: '静态图' })
  expect(f.urls.size).toBe(0)
  expect(f.draw).toHaveBeenCalledOnce()
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('已显示静态图'))
})

it.each(['stalled', 'error'])('confirms the final poster again after video %s', async event => {
  const f = fixture('interrupt-' + event)
  await advance()
  const canvas = f.view.container.querySelector('canvas')!
  expect(getFrame(canvas)?.placeholder).toBe(true)
  f.load()
  await advance()
  expect(getFrame(canvas)?.placeholder).toBeFalsy()
  expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  f.videos[0]!.dispatchEvent(new Event(event))
  await advance()
  expect(getFrame(canvas)).toMatchObject({ placeholder: false, fallback: '静态图' })
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
  expect(f.urls.size).toBe(0)
})

it.each(['silent', 'broken-audio'])('A23 %s tracks cannot interrupt the transparent movie', async name => {
  const f = fixture(name, name !== 'silent')
  await advance()
  f.load()
  await advance(250)
  expect(f.videos[0]!.muted).toBe(true)
  expect(f.urls).toEqual(new Set(['video/webm']))
  expect(f.requests).toEqual(name === 'silent' ? [false] : [false, true])
  if (name === 'silent') expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('无音轨'), 'ready')
  else expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('静音播放'))
  expect(f.draw.mock.calls.length).toBeGreaterThan(2)
  f.sample.mockReturnValue({ data: Uint8ClampedArray.of(0, 0, 0, 255) })
  await advance(120)
  expect(f.urls.size).toBe(0)
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
})

it('A23 switching pose, hiding, changing outfit and unmounting release audio and video', async () => {
  const f = fixture('release')
  await advance()
  f.load()
  await advance()
  expect(f.urls.size).toBe(2)
  f.change('release', 'touched')
  expect(f.urls.size).toBe(0)
  await advance()
  f.load()
  await advance()
  f.hide(true)
  const count = f.draw.mock.calls.length
  await advance(800)
  expect(f.draw.mock.calls.length).toBe(count)
  expect(f.urls.size).toBe(0)
  f.hide(false)
  await advance()
  f.load()
  await advance()
  f.change('new-outfit')
  expect(f.urls.size).toBe(0)
  await advance()
  f.load()
  await advance()
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(f.pause).toHaveBeenCalledTimes(8)
  for (const player of [...f.sounds, ...f.videos]) {
    expect(player.hasAttribute('src')).toBe(false)
    expect(player.onerror).toBeNull()
    expect(player.muted).toBe(true)
  }
})

it('A23 reduced motion skips media and a late IPC reply cannot start a removed player', async () => {
  const f = fixture('reduced', true, true)
  await advance()
  expect(f.requests).toEqual([])
  expect(f.notice).toHaveBeenCalledWith(expect.stringContaining('减少动态效果'))
  f.view.unmount()
  const active = fixture('late')
  const original = invoke.getMockImplementation()!
  let resolve!: (bytes: ArrayBuffer) => void
  invoke.mockImplementation((name, args) => name === 'read_pack_media'
    ? new Promise<ArrayBuffer>(done => { resolve = done }) : original(name, args))
  await advance()
  active.view.unmount()
  resolve(new ArrayBuffer(12))
  await advance()
  expect(active.videos).toHaveLength(0)
  expect(active.urls.size).toBe(0)
})

it('loads only the selected silent picture, with the same regions and aspect as the video frame', async () => {
  const f = fixture('desktop', true, false, false)
  await advance()
  expect(invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'desktop', assetId: 7 })
  expect(invoke).toHaveBeenCalledWith('read_pack_media', { packId: 'desktop', assetId: 7, audio: false })
  f.load()
  await advance(200)
  expect(f.requests).toEqual([false])
  expect(f.sounds).toHaveLength(0)
  const canvas = f.view.container.querySelector('canvas')!
  expect(canvas.dataset.aspect).toBe('2')
  expect(JSON.parse(canvas.dataset.regions!)).toEqual([{ id: 'body', x: 0, y: .1, width: 1, height: .8 }])
})

it.each([
  { winner: 7, order: [7] }, { winner: null, order: [7, null] },
  { winner: 2, order: [7, null, 2] }, { winner: -1, order: [7, null, 2] },
])('reduced motion tries asset poster, pack poster, idle still then built-in ($winner)', async ({ winner, order }) => {
  const f = fixture('fallback-order', true, true)
  const original = invoke.getMockImplementation()!
  const tried: (number | null)[] = []
  invoke.mockImplementation(async (name, args) => {
    if (name === 'read_pack_still') {
      tried.push(args.assetId)
      if (winner !== args.assetId) throw new Error('missing')
    }
    return original(name, args)
  })
  await advance()
  expect(tried).toEqual(order)
  expect(f.requests).toEqual([])
  expect(builtin).toHaveBeenCalledTimes(winner === -1 ? 1 : 0)
  expect(f.draw).toHaveBeenCalledTimes(winner === -1 ? 0 : 1)
})

it.each(['still', 'strip'])('only requests the independent audio of a %s when listening and releases on hide', async kind => {
  const f = fixture('image-' + kind)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      resolvedAction: args.action, regions: [], posterAvailable: false, idleStillId: 7,
      candidates: [{ assetId: 7, kind, frameCount: 2, fps: 8, perStrip: 6, hasAudio: true }],
    }
    if (name === 'read_pack_strip') return testPng('strip', 2)
    return original(name, args)
  })
  f.change('image-' + kind, 'touched')
  await advance(300)
  expect(f.requests).toEqual([true])
  expect(f.sounds).toHaveLength(1)
  expect(f.urls).toEqual(new Set(['audio/webm']))
  const count = f.draw.mock.calls.length
  f.sounds[0]!.dispatchEvent(new Event('error'))
  await advance(300)
  expect(f.urls.size).toBe(0)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('静音播放'))
  expect(f.draw.mock.calls.length).toBe(kind === 'still' ? count : count + 2)
  f.change()
  await advance()
  expect(f.urls.size).toBe(1)
  f.hide(true)
  await advance()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('toggling preview audio never refetches, restarts or drops the video', async () => {
  const f = fixture('listen', true, false, false)
  await advance()
  f.load()
  await advance()
  expect(f.requests).toEqual([false])
  const initial = f.draw.mock.calls.length
  f.change('listen', 'idle', true)
  await advance(100)
  expect(f.urls.size).toBe(2)
  expect(f.requests).toEqual([false, true])
  f.change('listen', 'idle', false)
  await advance(100)
  expect(f.urls).toEqual(new Set(['video/webm']))
  expect(f.requests).toEqual([false, true])
  expect(f.videos).toHaveLength(1)
  expect(f.pause).toHaveBeenCalledOnce()
  expect(f.draw.mock.calls.length).toBeGreaterThan(initial)
  expect(invoke.mock.calls.filter(([name]) => name === 'resolve_pack_action')).toHaveLength(1)
})

it('publishes at most 24 verified video frames per second and ignores retired audio callbacks', async () => {
  const f = fixture('frame-limit')
  await advance()
  f.load()
  await advance()
  const playing = f.sounds[0]!.onplaying!
  const loaded = f.videos[0]!.onloadeddata
  expect(loaded).toBeNull()
  f.change('frame-limit', 'idle', false)
  const notices = f.notice.mock.calls.length
  playing.call(f.sounds[0]!, new Event('playing'))
  await advance(999)
  expect(f.notice).toHaveBeenCalledTimes(notices)
  expect(f.sample.mock.calls.length).toBeGreaterThan(1)
  expect(f.sample.mock.calls.length).toBeLessThanOrEqual(24)
  expect(f.draw).toHaveBeenCalledTimes(1 + f.sample.mock.calls.length) // initial poster
  expect(f.videos).toHaveLength(1)
  expect(f.requests).toEqual([false, true])
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('drops a late poster decode on replacement without asking for another fallback or an old video', async () => {
  const f = fixture('old-outfit', true, false, false)
  let finish!: (value: ImageBitmap) => void
  const close = vi.fn()
  vi.mocked(createImageBitmap).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await advance()
  f.change('current-outfit')
  await advance()
  expect(f.draw).toHaveBeenCalledOnce()
  finish({ width: 10, height: 10, close } as ImageBitmap)
  await advance()
  expect(close).toHaveBeenCalledOnce()
  expect(f.draw).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.filter(([, args]) => args.packId === 'old-outfit')
    .map(([command]) => command)).toEqual(['resolve_pack_action', 'read_pack_still'])
  expect(f.requests).toEqual([false])
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  ['initial-empty', false, '首帧没有可见内容。'],
  ['later-empty', true, '视频播放中出现不可见帧。'],
  ['initial-read', false, '当前内核未能解码视频首帧。'],
  ['later-read', true, '视频播放中断。'],
] as const)('identifies the actual video failure stage for %s', async (name, started, reason) => {
  const f = fixture(name, false, false, false)
  await advance()
  if (started) {
    f.load()
    await advance(200)
    expect(f.draw.mock.calls.length).toBeGreaterThan(2)
    expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  }
  const empty = name.endsWith('empty')
  if (empty) f.sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 0) })
  else f.sample.mockImplementationOnce(() => { throw Error('pixel read unavailable') })
  if (!started) f.load()
  await advance(120)
  expect(f.notice).toHaveBeenLastCalledWith(reason + '已显示静态图。')
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
  expect(f.urls.size).toBe(0)
  if (empty) {
    f.change(name, 'playing', false)
    await advance()
    expect(f.requests).toEqual([false])
    expect(f.notice).toHaveBeenLastCalledWith(reason + '已显示静态图。')
  }
})

it.each([1500, undefined])('isolates a failed end at %s from a shorter cut of the same video', async end => {
  const id = 'same-start-' + end
  const f = fixture('initial-' + id, false, false, false)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (name, args) => {
    const result = await original(name, args)
    if (name === 'resolve_pack_action') result.candidates[0].cut = {
      inMs: 0, outMs: args.action === 'playing' ? 600 : end, mode: 'hold', markers: [],
    }
    return result
  })
  f.change(id, 'idle')
  await advance()
  const count = f.requests.length
  const request = invoke.mock.calls.find(([name]) => name === 'read_pack_media')![1]
  expect(request.cutStartMs).toBeUndefined()
  expect(request.cutEndMs).toBeUndefined()
  f.load()
  await advance(100)
  f.videos.at(-1)!.currentTime = 1.1
  f.sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 0) })
  await advance(120)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中出现不可见帧'))

  f.change(id, 'playing')
  await advance()
  expect(f.requests).toHaveLength(count + 1)
  f.load()
  await advance(100)
  expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  const short = f.videos.at(-1)!
  short.currentTime = .6
  short.dispatchEvent(new Event('timeupdate'))
  expect(short.hasAttribute('src')).toBe(false)

  f.change(id, 'idle')
  await advance()
  expect(f.requests).toHaveLength(count + 1)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中出现不可见帧'))
})

// WebKitGTK can report decoded frames and time updates without ever
// delivering the advertised video frame callback. Keep both clocks separate.
async function callbackPlayer(id: string) {
  const f = fixture(id, false, false, false)
  await advance()
  const video = f.videos[0]!
  const callbacks: (() => void)[] = []
  const cancel = vi.fn()
  let decoded = 1
  let dropped = 0
  let corrupted = 0
  let paused = false
  Object.defineProperties(video, {
    requestVideoFrameCallback: { value: (callback: () => void) => callbacks.push(callback) },
    cancelVideoFrameCallback: { value: cancel },
    getVideoPlaybackQuality: { value: () => ({
      totalVideoFrames: decoded, droppedVideoFrames: dropped, corruptedVideoFrames: corrupted,
    }) },
    paused: { get: () => paused },
  })
  f.load()
  await advance(60)
  expect(f.sample).toHaveBeenCalledOnce()
  expect(callbacks).toHaveLength(1)
  return {
    ...f, callbacks, cancel, video,
    frame(count: number, missing = dropped, broken = 0) {
      decoded = count
      dropped = missing
      corrupted = broken
    },
    progress(count: number, missing = 0) {
      decoded = count
      dropped = missing
      video.currentTime += .25
      video.dispatchEvent(new Event('timeupdate'))
    },
    pausePlayback(value: boolean) {
      paused = value
      video.dispatchEvent(new Event(value ? 'pause' : 'playing'))
    },
  }
}

it('uses the existing rate limit only after frames advance without callback delivery', async () => {
  const f = await callbackPlayer('silent-callback')
  f.progress(4)
  await advance(250)
  f.progress(7)
  expect(f.cancel).toHaveBeenCalledWith(1)
  expect(f.sample).toHaveBeenCalledTimes(2)
  f.callbacks[0]!() // already queued before cancellation
  await advance(200)
  expect(f.sample).toHaveBeenCalledTimes(2)
  f.frame(8)
  await advance(100)
  expect(f.sample).toHaveBeenCalledTimes(3)
  expect(f.callbacks).toHaveLength(1)
  f.pausePlayback(true)
  f.progress(11)
  await advance(300)
  expect(f.sample).toHaveBeenCalledTimes(3)
  f.pausePlayback(false)
  await advance(100)
  expect(f.sample).toHaveBeenCalledTimes(4)
  f.hide(true)
  await advance()
  expect(f.video.ontimeupdate).toBeNull()
  f.frame(14)
  f.callbacks[0]!()
  await advance(1000)
  expect(f.sample).toHaveBeenCalledTimes(4)
  expect(f.requests).toEqual([false])
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves healthy and low frame rates on callbacks and ignores dropped frames and counter resets', async () => {
  const f = await callbackPlayer('slow-callback')
  f.progress(Number.NaN)
  f.progress(12)
  for (const [frames, dropped] of [[13, 1], [18, 6], [1, 0], [2, 0]] as const) {
    await advance(700)
    f.progress(frames, dropped)
  }
  expect(f.sample).toHaveBeenCalledOnce()
  f.callbacks[0]!()
  await advance(60)
  f.progress(5)
  f.callbacks[1]!()
  await advance(150)
  f.progress(8)
  expect(f.sample).toHaveBeenCalledTimes(3)
  expect(f.cancel).not.toHaveBeenCalled()
  f.change('new-callback')
  await advance()
  expect(f.cancel).toHaveBeenCalledWith(3)
  f.callbacks[2]!()
  f.progress(16)
  await advance(250)
  expect(f.sample).toHaveBeenCalledTimes(3)
  expect(f.requests).toEqual([false, false])
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('checks alpha again when a silent callback is replaced and preserves the final poster', async () => {
  const f = await callbackPlayer('silent-empty')
  f.progress(3)
  await advance(250)
  f.sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 0) })
  f.progress(6)
  await advance()
  expect(f.notice).toHaveBeenLastCalledWith('视频播放中出现不可见帧。已显示静态图。')
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
  const canvas = f.view.container.querySelector('canvas')!
  expect(getFrame(canvas)).toMatchObject({ placeholder: false, fallback: '静态图' })
  f.callbacks[0]!()
  await advance(100)
  expect(f.sample).toHaveBeenCalledTimes(2)
  expect(f.urls.size).toBe(0)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('abandons a pending callback on pause and never runs a second clock after resume', async () => {
  const f = await callbackPlayer('paused-callback')
  f.progress(1)
  f.pausePlayback(true)
  f.progress(8)
  f.callbacks[0]!()
  await advance(200)
  expect(f.cancel).toHaveBeenCalledWith(1)
  expect(f.sample).toHaveBeenCalledOnce()
  f.pausePlayback(false)
  f.pausePlayback(false)
  expect(f.callbacks).toHaveLength(2)
  f.progress(9)
  await advance(250)
  f.progress(14)
  const base = f.sample.mock.calls.length
  for (let frame = 15; frame < 75; frame++) {
    f.progress(frame)
    f.callbacks[1]!()
    await advance(16)
  }
  const samples = f.sample.mock.calls.length - base
  expect(samples).toBeGreaterThan(1)
  expect(samples).toBeLessThanOrEqual(24)
  expect(f.callbacks).toHaveLength(2)
  f.view.unmount()
  f.callbacks[1]!()
  await advance(250)
  expect(f.sample).toHaveBeenCalledTimes(base + samples)
  expect(vi.getTimerCount()).toBe(0)
})

const webKit = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15'

function gtkEngine() {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) ' + webKit)
}

function gtkCut(id: string, offset: number, end = 1500, mode = 'loop', start = 500) {
  gtkEngine()
  const f = fixture(id, false, false, false)
  const original = invoke.getMockImplementation()!
  const urls = vi.spyOn(URL, 'createObjectURL')
  invoke.mockImplementation(async (name, args) => {
    const result = await original(name, args)
    if (name === 'resolve_pack_action') result.candidates[0].cut = { inMs: start, outMs: end, mode, markers: [] }
    if (name === 'read_pack_media' && args.cutStartMs === 500 && args.cutEndMs === end) {
      return Uint8Array.of(1, 2, 3, 4, 65, 70, 86, 84, 1, 0, offset & 255, offset >> 8).buffer
    }
    return result
  })
  f.change('new-' + id, 'picnic:bite')
  return { ...f, blobs: urls }
}

it.each([0, 667, 999])('uses the verified WebM seek offset on GTK, including loop restarts (%i µs)', async offset => {
  const f = gtkCut('precise-' + offset, offset)
  await advance()
  const video = f.videos.at(-1)!
  const blob = f.blobs.mock.calls.find(([b]) => b instanceof Blob && b.type === 'video/webm')![0] as Blob
  expect(blob.size).toBe(4)
  Object.defineProperty(video, 'duration', { value: 2 })
  f.load()
  expect(video.currentTime).toBeCloseTo(.5 + offset / 1e6, 8)
  expect(f.sample).not.toHaveBeenCalled()
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  expect(f.sample).toHaveBeenCalled()
  video.currentTime = 1.5
  video.dispatchEvent(new Event('timeupdate'))
  await advance(100)
  expect(video.currentTime).toBeCloseTo(.5 + offset / 1e6, 8)
  expect(f.requests).toEqual([false])
  f.view.unmount()
  expect(f.urls.size).toBe(0)
})

it.each(['loop', 'once', 'hold'])('keeps the previous canvas when a GTK read straddles the cut end (%s)', async mode => {
  const f = gtkCut('slow-end-' + mode, 0, 1500, mode)
  await advance()
  const video = f.videos.at(-1)!
  Object.defineProperty(video, 'duration', { value: 2 })
  f.load()
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  const clock = performance.now.bind(performance)
  let lag = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + lag)
  const before = f.draw.mock.calls.length
  const sample = f.sample.getMockImplementation()!
  video.currentTime = 1.427
  f.sample.mockImplementation(() => { lag += 524; return sample() })
  await advance(100)
  expect(lag).toBeGreaterThanOrEqual(524)
  expect(video.currentTime).toBe(1.427)
  expect(f.draw.mock.calls).toHaveLength(before)
  // A slow read is not a seek, a finished action or an interrupted video.
  expect(f.urls.size).toBe(1)
  video.currentTime = 1.5
  video.dispatchEvent(new Event('timeupdate'))
  await advance(100)
  if (mode === 'loop') {
    expect(video.currentTime).toBe(.5)
    expect(f.requests).toEqual([false])
  } else expect(video.hasAttribute('src')).toBe(false)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('still paints a slow GTK read inside the cut and rejects a late opaque frame', async () => {
  const f = gtkCut('slow-normal', 0)
  await advance()
  const video = f.videos.at(-1)!
  Object.defineProperty(video, 'duration', { value: 2 })
  f.load()
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  const clock = performance.now.bind(performance)
  let lag = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + lag)
  const before = f.draw.mock.calls.length
  const sample = f.sample.getMockImplementation()!
  video.currentTime = .7
  f.sample.mockImplementation(() => { lag += 300; return sample() })
  await advance(100)
  expect(f.draw.mock.calls.length).toBeGreaterThan(before)
  video.currentTime = 1.45
  f.sample.mockImplementation(() => { lag += 300; return { data: Uint8ClampedArray.of(23, 84, 18, 255) } })
  await advance(100)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('透明通道'))
  expect(video.hasAttribute('src')).toBe(false)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not seek past the decoded tail even if a hint is available', async () => {
  const f = gtkCut('precise-tail', 667, 501)
  await advance()
  const video = f.videos.at(-1)!
  Object.defineProperty(video, 'duration', { value: .5005 })
  f.load()
  expect(video.currentTime).toBe(.5)
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  expect(f.sample).toHaveBeenCalled()
})

it('checks the actual GTK cut frame for alpha before playing', async () => {
  const f = gtkCut('opaque-precise', 666)
  await advance()
  const video = f.videos.at(-1)!
  Object.defineProperty(video, 'duration', { value: 2 })
  f.sample.mockReturnValue({ data: Uint8ClampedArray.of(44, 33, 20, 255) })
  f.load()
  expect(video.currentTime).toBeCloseTo(.500666, 8)
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  expect(f.draw.mock.calls.every(([frame]) => frame === f.poster)).toBe(true)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('透明通道'))
  expect(f.urls.size).toBe(0)
})

it('rejects a malformed GTK seek packet before decoding', async () => {
  const f = gtkCut('bad-packet', 1000)
  await advance()
  expect(f.videos).toHaveLength(0)
  expect(f.urls.size).toBe(0)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('读取视频'))
})

it.each(['once', 'hold'])('ends a short GTK cut without waiting for missing frame callbacks (%s)', async mode => {
  const f = gtkCut('short-' + mode, 666, 648, mode)
  await advance()
  const video = f.videos.at(-1)!
  const callback = vi.fn(() => 5)
  Object.defineProperties(video, {
    duration: { value: 2 },
    requestVideoFrameCallback: { value: callback },
  })
  f.load()
  video.dispatchEvent(new Event('seeked'))
  await advance(30)
  expect(f.sample).toHaveBeenCalledTimes(1)
  video.currentTime = .583
  await advance(90)
  expect(f.sample.mock.calls.length).toBeGreaterThan(1)
  const before = f.sample.mock.calls.length
  video.currentTime = .648
  await advance(80)
  expect(f.sample).toHaveBeenCalledTimes(before)
  expect(callback).not.toHaveBeenCalled()
  expect(video.hasAttribute('src')).toBe(false)
  expect(f.requests).toEqual([false])
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('requests a bounded GTK copy even at zero, without a seek trailer', async () => {
  const f = gtkCut('zero-cut', 0, 80, 'loop', 0)
  await advance()
  const request = invoke.mock.calls.find(([name]) => name === 'read_pack_media')![1]
  expect(request.cutStartMs).toBeUndefined()
  expect(request.cutEndMs).toBe(80)
  const video = f.videos.at(-1)!
  Object.defineProperty(video, 'duration', { value: 2 })
  f.load()
  await advance(50)
  video.currentTime = .08
  await advance(50)
  expect(video.currentTime).toBe(0)
  expect(f.sample).toHaveBeenCalled()
  expect(f.requests).toEqual([false])
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

async function gtkPlayer(id: string) {
  gtkEngine()
  const f = fixture(id)
  await advance()
  const video = f.videos[0]!
  expect(video.loop).toBe(false) // must be set before loading the first frame
  f.load()
  await advance()
  const replay = vi.fn(async () => {})
  Object.defineProperties(video, {
    duration: { value: 2 },
    ended: { get: () => video.currentTime === 2 },
    play: { value: replay },
  })
  return { ...f, video, replay }
}

it('plays the second half on WebKitGTK and realigns the same sound when the whole video repeats', async () => {
  const f = await gtkPlayer('gtk-loop')
  const sound = f.sounds[0]!
  Object.defineProperty(sound, 'duration', { value: 2 })
  for (const time of [1, 1.25, 1.96]) {
    f.video.currentTime = time
    f.video.dispatchEvent(new Event('timeupdate'))
    await advance(100)
    expect(f.video.currentTime).toBe(time)
  }
  sound.currentTime = 1.96
  f.video.currentTime = 2
  f.video.dispatchEvent(new Event('timeupdate'))
  expect(f.video.currentTime).toBe(0)
  f.video.dispatchEvent(new Event('seeked'))
  expect(sound.currentTime).toBe(0)
  expect(f.replay).not.toHaveBeenCalled()
  expect(f.requests).toEqual([false, true])
  expect(f.sounds).toHaveLength(1)
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('restarts a paused WebKitGTK loop only at ended and ignores late events after hiding', async () => {
  const f = await gtkPlayer('gtk-paused')
  Object.defineProperty(f.video, 'paused', { value: true })
  f.video.dispatchEvent(new Event('pause'))
  f.video.currentTime = 1.6
  f.video.dispatchEvent(new Event('timeupdate'))
  await advance(500)
  expect(f.replay).not.toHaveBeenCalled()
  const ended = f.video.onended!
  f.video.currentTime = 2
  f.video.dispatchEvent(new Event('ended'))
  expect(f.video.currentTime).toBe(0)
  f.video.dispatchEvent(new Event('timeupdate'))
  expect(f.replay).toHaveBeenCalledOnce()
  f.hide(true)
  await advance()
  expect(f.video.onended).toBeNull()
  f.video.currentTime = 2
  ended.call(f.video, new Event('ended'))
  expect(f.replay).toHaveBeenCalledOnce()
  expect(f.urls.size).toBe(0)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  ['MacIntel', webKit],
  ['Linux x86_64', 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'],
  ['Win32', 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0'],
])('keeps the native whole video loop on %s with %s', async (platform, agent) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const f = fixture('native-' + platform, false)
  await advance()
  expect(f.videos[0]!.loop).toBe(true)
  expect(f.videos[0]!.onended).toBeNull()
  f.view.unmount()
})

async function gtkTail(id: string) {
  gtkEngine()
  const f = await callbackPlayer(id)
  Object.defineProperties(f.video, {
    duration: { value: 2, configurable: true },
    networkState: { value: HTMLMediaElement.NETWORK_IDLE, configurable: true },
    readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA, configurable: true },
  })
  f.progress(4)
  await advance(250)
  f.progress(7)
  f.frame(22)
  f.video.currentTime = 1.916
  return f
}

async function gtkLocalLoop(id: string) {
  const f = await gtkTail(id)
  Object.defineProperties(f.video, {
    buffered: { value: { length: 1, start: () => 0, end: () => 2 }, configurable: true },
    networkState: { value: HTMLMediaElement.NETWORK_LOADING },
    readyState: { value: HTMLMediaElement.HAVE_FUTURE_DATA },
  })
  f.video.currentTime = .75
  await advance(80)
  return { ...f, stall() { f.video.dispatchEvent(new Event('stalled')) } }
}

async function gtkBufferedCut(id: string, mode = 'loop') {
  const f = gtkCut('buffered-cut-' + id, 667, 1500, mode)
  await advance()
  const video = f.videos.at(-1)!
  let frames = 1
  Object.defineProperties(video, {
    duration: { value: 2 },
    requestVideoFrameCallback: { value: () => 4 },
    getVideoPlaybackQuality: { value: () => ({ totalVideoFrames: frames, droppedVideoFrames: 0 }) },
    buffered: { value: { length: 1, start: () => 0, end: () => 2 }, configurable: true },
    networkState: { value: video.NETWORK_LOADING },
    readyState: { value: video.HAVE_FUTURE_DATA },
  })
  f.load()
  video.dispatchEvent(new Event('seeked'))
  await advance(100)
  function progress(position: number, delivered: number) {
    video.currentTime = position
    frames = delivered
    video.dispatchEvent(new Event('timeupdate'))
  }
  progress(.75, 4)
  progress(1, 7)
  return { ...f, video, progress, stall() { video.dispatchEvent(new Event('stalled')) } }
}

it.each(['within', 'rewind'])('requires a verified frame after stalled across a GTK cut (%s)', async where => {
  const f = await gtkBufferedCut(where)
  const samples = f.sample.mock.calls.length
  f.stall()
  expect(f.video.hasAttribute('src')).toBe(true)
  if (where === 'rewind') {
    f.progress(1.5, 7)
    await advance(100)
    expect(f.sample.mock.calls.length).toBe(samples)
    expect(f.video.currentTime).toBeCloseTo(.500667, 8)
    f.video.dispatchEvent(new Event('seeked'))
  }
  f.progress(where === 'within' ? 1.25 : .75, 10)
  await advance(1100)
  expect(f.sample.mock.calls.length).toBeGreaterThan(samples)
  expect(f.requests).toEqual([false])
  expect(f.video.hasAttribute('src')).toBe(true)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['once', 'hold', 'partial', 'seeking', 'frozen', 'hidden'])('preserves GTK cut fallback and cleanup (%s)', async kind => {
  const f = await gtkBufferedCut(kind, kind === 'once' || kind === 'hold' ? kind : 'loop')
  if (kind === 'partial') Object.defineProperty(f.video, 'buffered', {
    value: { length: 1, start: () => .5, end: () => 1.5 },
  })
  if (kind === 'seeking') Object.defineProperty(f.video, 'seeking', { value: true })
  f.stall()
  if (kind === 'hidden') f.hide(true)
  if (kind === 'frozen') {
    await advance(800)
    expect(f.video.hasAttribute('src')).toBe(true)
    f.stall()
    await advance(201)
  }
  await advance()
  expect(f.urls.size).toBe(0)
  if (kind !== 'hidden') expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中断'))
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps a buffered GTK loop through a spurious stall only after another verified frame', async () => {
  const f = await gtkLocalLoop('gtk-local')
  const before = f.sample.mock.calls.length
  f.stall()
  f.progress(23)
  await advance(1300)
  expect(f.video.hasAttribute('src')).toBe(true)
  expect(f.sample).toHaveBeenCalledTimes(before + 1)
  expect(f.requests).toEqual([false])
  expect(f.notice).not.toHaveBeenCalledWith(expect.stringContaining('视频播放中断'))
  f.stall()
  f.view.unmount()
  expect(f.urls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['clock', 'counter', 'neither'])('limits a stalled GTK loop even with only %s progress', async kind => {
  const f = await gtkLocalLoop('gtk-local-' + kind)
  f.stall()
  if (kind === 'clock') f.video.currentTime = 1
  if (kind === 'counter') f.frame(24)
  await advance(660)
  expect(f.video.hasAttribute('src')).toBe(true)
  f.stall()
  await advance(350)
  expect(f.urls.size).toBe(0)
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中断'))
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['partial', 'split', 'current', 'error', 'invisible', 'hide'])('preserves %s fallback and cleanup during a GTK stall', async kind => {
  const f = await gtkLocalLoop('gtk-stall-' + kind)
  if (kind === 'partial' || kind === 'split') Object.defineProperty(f.video, 'buffered', {
    value: { length: kind === 'partial' ? 1 : 2, start: () => 0, end: () => kind === 'partial' ? 1.9 : 2 },
  })
  if (kind === 'current') Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
  f.stall()
  if (kind === 'error') f.video.dispatchEvent(new Event('error'))
  if (kind === 'invisible') {
    f.sample.mockReturnValueOnce({ data: new Uint8ClampedArray(8) })
    f.progress(24)
  }
  if (kind === 'hide') f.hide(true)
  await advance(100)
  expect(f.urls.size).toBe(0)
  if (kind === 'invisible') expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中出现不可见帧'))
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers a fully loaded final frame without ended, never rewinding still or slowly advancing frames early', async () => {
  const f = await gtkTail('gtk-tail')
  f.video.currentTime = 1.1
  await advance(1800)
  expect(f.video.currentTime).toBe(1.1)
  for (const time of [1.76, 1.8, 1.9, 1.916]) {
    f.video.currentTime = time
    await advance(850)
    expect(f.video.currentTime).toBe(time)
  }
  f.frame(23)
  await advance(400)
  expect(f.video.currentTime).toBe(1.916)
  f.pausePlayback(true)
  await advance(1500)
  f.pausePlayback(false)
  await advance(700)
  expect(f.video.currentTime).toBe(1.916)
  await advance(500)
  expect(f.video.currentTime).toBe(0)
  expect(f.requests).toEqual([false])
  f.frame(1)
  await advance(100)
  f.video.currentTime = 1.916
  f.frame(22)
  await advance(1200)
  expect(f.video.currentTime).toBe(0)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('never loops an ignored recovery seek or restarts an old GTK video after replacement', async () => {
  const f = await gtkTail('gtk-stuck')
  const rewind = vi.fn()
  Object.defineProperty(f.video, 'currentTime', { get: () => 1.916, set: rewind })
  await advance(4500)
  expect(rewind).toHaveBeenCalledExactlyOnceWith(0)
  f.change('gtk-new-pack')
  await advance(1800)
  expect(rewind).toHaveBeenCalledOnce()
  expect(f.video.onended).toBeNull()
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not classify buffering or a hidden GTK player as a stalled loop', async () => {
  const f = await gtkTail('gtk-buffering')
  Object.defineProperty(f.video, 'networkState', { value: HTMLMediaElement.NETWORK_LOADING })
  await advance(1500)
  Object.defineProperty(f.video, 'networkState', { value: HTMLMediaElement.NETWORK_IDLE })
  Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
  await advance(1500)
  Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_ENOUGH_DATA })
  await advance(650)
  expect(f.video.currentTime).toBe(1.916)
  f.hide(true)
  await advance(1500)
  expect(f.video.currentTime).toBe(1.916)
  expect(f.video.onended).toBeNull()
  f.hide(false)
  await advance()
  expect(f.videos.at(-1)).not.toBe(f.video)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

const emptyRead = { data: Uint8ClampedArray.of(0, 0, 0, 0) }
const validRead = { data: Uint8ClampedArray.of(0, 0, 0, 0, 23, 84, 18, 255) }

it('verifies a missing GTK draw once, painting only the validated result from the same frame', async () => {
  const f = await gtkTail('gtk-same-frame')
  const reads = f.sample.mock.calls.length
  const paints = f.draw.mock.calls.length
  f.sample.mockReturnValueOnce(emptyRead)
  await advance(250)
  expect(f.sample).toHaveBeenCalledTimes(reads + 2)
  expect(f.draw).toHaveBeenCalledTimes(paints + 1)
  expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  expect(f.requests).toEqual([false])
  f.frame(23)
  await advance(200)
  expect(f.sample).toHaveBeenCalledTimes(reads + 3)
  expect(f.draw).toHaveBeenCalledTimes(paints + 2)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['empty', 'opaque', 'changed-counts', 'changed-time', 'paused'])('falls back without publishing a bad GTK recheck (%s)', async kind => {
  const f = await gtkTail('gtk-failed-' + kind)
  const reads = f.sample.mock.calls.length
  const paints = f.draw.mock.calls.length
  f.sample.mockReturnValueOnce(emptyRead).mockImplementationOnce(() => {
    if (kind === 'empty') return emptyRead
    if (kind === 'opaque') return { data: Uint8ClampedArray.of(45, 35, 20, 255) }
    if (kind === 'changed-counts') f.frame(23, 1) // delivered count alone did not change
    if (kind === 'changed-time') f.video.currentTime = 1.95
    if (kind === 'paused') f.pausePlayback(true)
    return validRead
  })
  await advance(200)
  expect(f.sample).toHaveBeenCalledTimes(reads + 2)
  expect(f.draw).toHaveBeenCalledTimes(paints + 1)
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
  expect(f.urls.size).toBe(0)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['clock', 'quality', 'reset', 'buffering', 'faint'])('never rechecks a changed or nonzero GTK sample (%s)', async kind => {
  const f = await gtkTail('gtk-ineligible-' + kind)
  if (kind === 'reset') f.frame(0)
  const reads = f.sample.mock.calls.length
  f.sample.mockImplementationOnce(() => {
    if (kind === 'clock') f.video.currentTime = 1.95
    if (kind === 'quality') f.frame(23)
    if (kind === 'buffering') Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_METADATA })
    if (kind === 'faint') return { data: Uint8ClampedArray.of(0, 0, 0, 1) }
    return emptyRead
  })
  await advance(200)
  expect(f.sample).toHaveBeenCalledTimes(reads + 1)
  expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
  expect(f.urls.size).toBe(0)
})

it('retains immediate fallback on a blank GTK first frame', async () => {
  gtkEngine()
  const f = fixture('gtk-blank-first', false)
  await advance()
  f.sample.mockReturnValueOnce(emptyRead)
  f.load()
  await advance(300)
  expect(f.sample).toHaveBeenCalledOnce()
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('首帧没有可见内容'))
  expect(f.urls.size).toBe(0)
})

it('recovers an all-zero GTK read on a fully buffered local video still reporting loading', async () => {
  const f = await gtkLocalLoop('gtk-buffered-read')
  const reads = f.sample.mock.calls.length
  const paints = f.draw.mock.calls.length
  f.video.currentTime = .753190319
  f.frame(10, 1)
  f.sample.mockReturnValueOnce(emptyRead)
  await advance(200)
  expect(f.sample).toHaveBeenCalledTimes(reads + 2)
  expect(f.draw).toHaveBeenCalledTimes(paints + 1)
  expect(f.draw.mock.calls.at(-1)![0]).not.toBe(f.poster)
  expect(f.requests).toEqual([false])
  expect(f.video.currentTime).toBe(.753190319)
  f.view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['partial', 'split', 'offset', 'unknown', 'damaged', 'current', 'enough', 'error', 'faint', 'opaque'])(
  'does not retry an ineligible loading GTK sample (%s)', async kind => {
    const f = await gtkLocalLoop('gtk-buffer-ineligible-' + kind)
    const reads = f.sample.mock.calls.length
    f.frame(23, 0, kind === 'damaged' ? 1 : 0)
    if (kind === 'unknown') Object.defineProperty(f.video, 'duration', { value: NaN })
    if (kind === 'current') Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
    if (kind === 'enough') Object.defineProperty(f.video, 'readyState', { value: HTMLMediaElement.HAVE_ENOUGH_DATA })
    if (kind === 'error') Object.defineProperty(f.video, 'error', { value: { code: 3 } })
    Object.defineProperty(f.video, 'buffered', { value: {
      length: kind === 'split' ? 2 : 1,
      start: () => kind === 'offset' ? .001 : 0,
      end: () => kind === 'partial' ? 1.99 : 2,
    } })
    const alpha = kind === 'opaque' ? 255 : kind === 'faint' ? 1 : 0
    f.sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, alpha) })
    await advance(200)
    expect(f.sample).toHaveBeenCalledTimes(reads + 1)
    expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
    expect(f.urls.size).toBe(0)
  },
)

it.each(['idle', 'range', 'duration', 'corrupt', 'dropped', 'position', 'paused', 'rate', 'empty', 'opaque'])(
  'refuses an invalid second read while GTK reports loading (%s)', async kind => {
    const f = await gtkLocalLoop('gtk-buffer-changed-' + kind)
    const reads = f.sample.mock.calls.length
    const paints = f.draw.mock.calls.length
    f.frame(23)
    f.sample.mockReturnValueOnce(emptyRead).mockImplementationOnce(() => {
      if (kind === 'idle') Object.defineProperties(f.video, {
        readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA },
        networkState: { value: HTMLMediaElement.NETWORK_IDLE },
      })
      if (kind === 'range') Object.defineProperty(f.video, 'buffered', {
        value: { length: 1, start: () => 0, end: () => 2.1 },
      })
      if (kind === 'duration') Object.defineProperty(f.video, 'duration', { value: 1.9 })
      if (kind === 'corrupt') f.frame(23, 0, 1)
      if (kind === 'dropped') f.frame(24, 1)
      if (kind === 'position') f.video.currentTime += .001
      if (kind === 'paused') f.pausePlayback(true)
      if (kind === 'rate') f.video.playbackRate = 2
      if (kind === 'empty') return emptyRead
      if (kind === 'opaque') return { data: Uint8ClampedArray.of(0, 0, 0, 255) }
      return validRead
    })
    await advance(200)
    expect(f.sample).toHaveBeenCalledTimes(reads + 2)
    expect(f.draw).toHaveBeenCalledTimes(paints + 1)
    expect(f.draw.mock.calls.at(-1)![0]).toBe(f.poster)
    expect(f.urls.size).toBe(0)
  },
)

it.each(['seeking', 'clock', 'state', 'counter', 'range', 'unavailable'])(
  'validates the loading GTK sample before a second read (%s)', async kind => {
    const f = await gtkLocalLoop('gtk-loading-' + kind)
    const reads = f.sample.mock.calls.length
    f.frame(23)
    f.sample.mockImplementationOnce(() => {
      if (kind === 'seeking') Object.defineProperty(f.video, 'seeking', { value: true })
      if (kind === 'clock') f.video.currentTime += .001
      if (kind === 'state') Object.defineProperty(f.video, 'networkState', { value: HTMLMediaElement.NETWORK_IDLE })
      if (kind === 'counter') f.frame(24)
      if (kind === 'range') Object.defineProperty(f.video, 'buffered', {
        value: { length: 1, start: () => 0, end: () => 2.2 },
      })
      if (kind === 'unavailable') Object.defineProperty(f.video, 'buffered', { get: () => { throw Error() } })
      return emptyRead
    })
    await advance(200)
    expect(f.sample).toHaveBeenCalledTimes(reads + 1)
    expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('视频播放中出现不可见帧'))
    expect(f.urls.size).toBe(0)
  },
)
