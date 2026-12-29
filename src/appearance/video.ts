import { invoke } from '@tauri-apps/api/core'

export interface Choice { id: number; audio: boolean }

interface Options {
  packId: string
  action: string
  choices: Choice[]
  listen: boolean
  paint: (frame: HTMLCanvasElement) => void
  fallback: (reason: string) => void
  notice: (message: string) => void
}

const unavailable = '当前内核未能解码视频首帧。'
const opaque = '视频缺少透明背景，或当前内核丢失了透明通道。'
const muted = '音轨不可用，已静音播放。'

// Per-WebView only. Do not persist media, probe failures or device identifiers.
// A new engine/process starts fresh. Always validate a frame before showing it,
// even on a cache hit, since an individual stream can lose alpha mid-playback.
const probes = new Map<string, string>()
function remember(key: string, failure = '') {
  probes.delete(key)
  probes.set(key, failure)
  if (probes.size > 128) probes.delete(probes.keys().next().value!)
}

function release(element?: HTMLMediaElement) {
  if (!element) return
  element.onloadeddata = element.onerror = element.onplaying = element.onstalled = null
  element.muted = true
  element.pause()
  const url = element.getAttribute('src')
  element.removeAttribute('src')
  element.load()
  if (url) URL.revokeObjectURL(url)
}

function transparency(pixels: Uint8ClampedArray) {
  let clear = false
  let visible = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]! < 24) clear = true
    else visible = true
    if (clear && visible) return ''
  }
  return clear ? '首帧没有可见内容。' : opaque
}

export function playVideo({ packId, action, choices, listen, paint, fallback, notice }: Options) {
  const keyFor = ({ id }: Choice) => [navigator.platform, navigator.userAgent, packId, id].join('/')
  const playable = choices.filter(movie => !probes.get(keyFor(movie)))
  const choice = playable[Math.floor(Math.random() * playable.length)]
  if (!choice) {
    fallback(probes.get(keyFor(choices[0]!)) || unavailable)
    return () => {}
  }
  const key = keyFor(choice)
  const read = (audio: boolean) => invoke<ArrayBuffer>('read_pack_media', {
    packId, action, index: choice.id, audio,
  })
  const video = document.createElement('video')
  const frame = document.createElement('canvas')
  let sound: HTMLAudioElement | undefined
  let timer: number | undefined
  let videoCallback: number | undefined
  let watchdog: number | undefined
  let soundTimer: number | undefined
  let disposed = false
  let silenced = false
  let shown = false
  let updated = -Infinity

  function stop() {
    if (disposed) return
    disposed = true
    window.clearTimeout(watchdog)
    window.clearTimeout(timer)
    window.clearTimeout(soundTimer)
    if (videoCallback !== undefined) video.cancelVideoFrameCallback?.(videoCallback)
    release(sound)
    release(video)
    frame.width = frame.height = 0
  }

  function fail(message: string, cache = false) {
    if (disposed) return
    if (cache) remember(key, message)
    stop()
    fallback(message)
  }

  function silence() {
    if (disposed || silenced) return
    silenced = true
    window.clearTimeout(soundTimer)
    release(sound)
    sound = undefined
    notice(muted)
  }

  async function audio() {
    const bytes = await read(true)
    if (disposed) return
    sound = document.createElement('audio')
    sound.volume = 0.45
    sound.loop = true
    sound.onerror = sound.onstalled = silence
    sound.onplaying = () => window.clearTimeout(soundTimer)
    sound.onloadeddata = () => {
      if (sound && Number.isFinite(sound.duration) && sound.duration > 0) {
        sound.currentTime = video.currentTime % sound.duration
      }
    }
    soundTimer = window.setTimeout(silence, 5000)
    sound.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }))
    await sound.play()
  }

  // Decode off-screen, inspect the *unletterboxed* image, then copy only
  // that exact checked frame. Transparent margins added by layout never count.
  function show(): boolean {
    if (disposed) return false
    try {
      const { videoWidth: w, videoHeight: h } = video
      if (!w || !h || w > 1920 || h > 1920 || w * h > 1920 * 1080) throw new Error()
      const scale = Math.min(1, 384 / Math.max(w, h))
      const width = Math.max(1, Math.round(w * scale))
      const height = Math.max(1, Math.round(h * scale))
      if (frame.width !== width || frame.height !== height) {
        frame.width = width
        frame.height = height
      }
      const context = frame.getContext('2d', { willReadFrequently: true })
      if (!context) throw new Error()
      context.clearRect(0, 0, width, height)
      context.drawImage(video, 0, 0, width, height)
      const reason = transparency(context.getImageData(0, 0, width, height).data)
      if (reason) {
        fail(reason, true)
        return false
      }
      paint(frame)
      if (!shown) remember(key)
      shown = true
      updated = performance.now()
      return true
    } catch {
      fail(unavailable)
      return false
    }
  }

  function tick() {
    if (disposed) return
    if (performance.now() - updated >= 1000 / 24 && !show()) return
    if (typeof video.requestVideoFrameCallback === 'function') {
      videoCallback = video.requestVideoFrameCallback(tick)
    } else {
      timer = window.setTimeout(tick, 1000 / 24)
    }
  }

  async function start() {
    const bytes = await read(false)
    if (disposed) return
    video.muted = true
    video.loop = true
    video.playsInline = true
    video.preload = 'auto'
    video.onstalled = () => fail('视频播放中断。')
    video.onerror = () => fail(shown ? '视频播放中断。' : unavailable, !shown)
    video.onloadeddata = () => {
      video.onloadeddata = null
      if (!show()) return
      void video.play().then(() => {
        if (disposed) return
        window.clearTimeout(watchdog)
        notice(choice!.audio ? listen ? '已开启预览音轨。' : '透明视频正常，默认静音。' : '透明视频正常，此动作无音轨。')
        tick()
        if (listen && choice!.audio) void audio().catch(silence)
      }).catch(() => fail('系统未允许视频播放。'))
    }
    watchdog = window.setTimeout(() => fail('视频解码或启动超时。'), 5000)
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }))
    video.load()
  }
  void start().catch(() => fail('无法读取视频副本。'))
  return stop
}
