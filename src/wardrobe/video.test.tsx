// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PackFrame } from './PackFairy'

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

function fixture(id: string, audio = true, reduced = false) {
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
      Object.defineProperties(this, { videoWidth: { value: 80 }, videoHeight: { value: 40 } })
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
    if (name === 'read_pack_chunk') return { videos: [{ id: 7, audio }], regions: [] }
    if (name === 'read_pack_frame') return btoa('poster')
    if (name !== 'read_pack_media' || args.index !== 7) throw new Error()
    requests.push(args.audio)
    return new ArrayBuffer(12)
  })
  const frame = (packId = id, action = 'idle') => <PackFrame size={88} packId={packId}
    action={action} listen onNotice={notice} fallback="failed" />
  const view = render(frame())
  return {
    view, urls, videos, sounds, pause, draw, sample, requests, poster, notice,
    change(packId = id, action = 'idle') { view.rerender(frame(packId, action)) },
    load() { videos.at(-1)!.dispatchEvent(new Event('loadeddata')) },
    hide(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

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
  if (reason === 'error') f.videos[0]!.dispatchEvent(new Event('error'))
  await advance(5100)
  expect(f.urls.size).toBe(0)
  expect(f.draw).toHaveBeenCalledOnce()
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining('已显示静态图'))
})

it.each(['silent', 'broken-audio'])('A23 %s tracks cannot interrupt the transparent movie', async name => {
  const f = fixture(name, name !== 'silent')
  await advance()
  f.load()
  await advance(250)
  expect(f.videos[0]!.muted).toBe(true)
  expect(f.urls).toEqual(new Set(['video/webm']))
  expect(f.requests).toEqual(name === 'silent' ? [false] : [false, true])
  expect(f.notice).toHaveBeenLastCalledWith(expect.stringContaining(name === 'silent' ? '无音轨' : '静音播放'))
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
