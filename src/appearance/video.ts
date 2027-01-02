import type { Cut } from './atomic'
import { invoke } from '@tauri-apps/api/core'

interface Track {
  packId: string
  assetId: number
  notice: (message: string) => void
  audioReady: () => void
}

interface Options {
  packId: string
  assetId: number
  ready: (video: HTMLVideoElement) => void
  cut?: Cut
  finished?: () => void
  paint: (frame: HTMLCanvasElement) => void
  fallback: (reason: string) => void
}

const unavailable = '当前内核未能解码视频首帧。'
const interrupted = '视频播放中断。'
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
  element.onloadeddata = element.onerror = element.onplaying = element.onpause = element.onstalled = null
  element.onended = element.onseeked = element.ontimeupdate = null
  element.muted = true
  element.pause()
  const url = element.getAttribute('src')
  element.removeAttribute('src')
  element.load()
  if (url) URL.revokeObjectURL(url)
}

function transparency(pixels: Uint8ClampedArray, shown: boolean) {
  let clear = false
  let visible = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]! < 24) clear = true
    else visible = true
    if (clear && visible) return ''
  }
  if (!clear) return opaque
  return shown ? '视频播放中出现不可见帧。' : '首帧没有可见内容。'
}

// Only GTK seeks into a cropped video request the AFVT v1 trailer. The
// decoder gets only the playback copy, excluding all IPC metadata.
async function readMedia(packId: string, assetId: number, audio: boolean, cutStartMs?: number, cutEndMs?: number) {
  const payload = await invoke<ArrayBuffer>('read_pack_media', { packId, assetId, audio, cutStartMs, cutEndMs })
  if (cutStartMs === undefined) return { bytes: payload, offsetUs: 0 }
  const size = payload.byteLength - 8
  if (size < 1 || size > 16 * 1024 * 1024) throw Error('视频副本长度无效')
  const trailer = new DataView(payload, size)
  const offsetUs = trailer.getUint16(6, true)
  if (trailer.getUint32(0) !== 0x41465654 || trailer.getUint16(4, true) !== 1 || offsetUs >= 1000) {
    throw Error('视频剪入点响应无效')
  }
  return { bytes: new Uint8Array(payload, 0, size), offsetUs }
}

// Only the wardrobe opts in. Each audio track has its own lifetime, including
// optional tracks on still images and sprite sheets.
export function playSound({ packId, assetId, notice, audioReady }: Track, sync?: HTMLVideoElement) {
  let sound: HTMLAudioElement | undefined
  let disposed = false
  const timer = window.setTimeout(silence, 5000)
  function stop() {
    if (disposed) return
    disposed = true
    window.clearTimeout(timer)
    sync?.removeEventListener('seeked', align)
    release(sound)
  }
  function align() {
    if (!disposed && sync && sound && Number.isFinite(sound.duration) && sound.duration > 0) {
      try { sound.currentTime = sync.currentTime % sound.duration } catch { silence() }
    }
  }
  function silence() {
    if (disposed) return
    stop()
    notice(muted)
  }
  async function start() {
    const { bytes } = await readMedia(packId, assetId, true)
    if (disposed) return
    sound = document.createElement('audio')
    sound.volume = 0.45
    sound.loop = true
    sound.onerror = sound.onstalled = silence
    sound.onplaying = () => {
      if (disposed) return
      window.clearTimeout(timer)
      audioReady()
      notice('已开启预览音轨。')
    }
    sound.onloadeddata = align
    sync?.addEventListener('seeked', align)
    sound.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }))
    await sound.play()
  }
  void start().catch(silence)
  return stop
}

export function playVideo({ packId, assetId, ready, paint, fallback, cut, finished }: Options) {
  const startMs = cut?.inMs ?? 0
  const endMs = cut?.outMs ?? Infinity
  let seekTime = startMs / 1000
  const looping = !cut || cut.mode === 'loop'
  const wholeLoop = looping && !startMs && endMs === Infinity
  // WebKitGTK can rewind native loops before the last second. Use the
  // existing cut loop from load time; switching midway can lose ended.
  const webKitGtk = navigator.platform.startsWith('Linux') &&
    /AppleWebKit\/.* Version\/[\d.]+ Safari\//.test(navigator.userAgent)
  const nativeLoop = wholeLoop && !webKitGtk
  // A short GTK clip can end before two timeupdates can establish
  // missing frame callbacks. Start directly on the same 24 Hz timer.
  const shortCut = webKitGtk && endMs - startMs <= 350
  const key = [navigator.platform, navigator.userAgent, packId, assetId, startMs, endMs].join('/')
  const rejection = probes.get(key)
  if (rejection) {
    fallback(rejection)
    return () => {}
  }
  const video = document.createElement('video')
  const frame = document.createElement('canvas')
  let firstFrame: number | undefined
  let timer: number | undefined
  let videoCallback: number | undefined
  let checkpoint: number | undefined
  let missedCallbacks = false
  let sampledFrame: number | undefined
  let watchdog: number | undefined
  let disposed = false
  let shown = false
  let updated = -Infinity
  let tailPosition = -1
  let tailSince = 0
  let recoveringTail = false
  let stall: { timer: number; position: number; frames: number } | undefined

  function cancelPending() {
    window.clearTimeout(timer)
    timer = undefined
    checkpoint = undefined
    tailPosition = -1
    const pending = videoCallback
    videoCallback = undefined
    if (pending !== undefined) video.cancelVideoFrameCallback?.(pending)
  }

  function stop() {
    if (disposed) return
    disposed = true
    if (stall) window.clearTimeout(stall.timer)
    window.clearTimeout(watchdog)
    cancelPending()
    if (firstFrame !== undefined) window.cancelAnimationFrame(firstFrame)
    release(video)
    frame.width = frame.height = 0
  }

  function fail(message: string, cache = false) {
    if (disposed) return
    if (cache) remember(key, message)
    stop()
    fallback(message)
  }

  function readPixels(context: CanvasRenderingContext2D, width: number, height: number) {
    context.clearRect(0, 0, width, height)
    context.drawImage(video, 0, 0, width, height)
    return context.getImageData(0, 0, width, height).data
  }

  function readyToRead() {
    return video.readyState === video.HAVE_ENOUGH_DATA && video.networkState === video.NETWORK_IDLE
  }

  type Coverage = { duration: number; end: number }
  function completeBuffer(): Coverage | undefined {
    try {
      const { buffered, duration } = video
      if (Number.isFinite(duration) && duration > 0 && buffered.length === 1 && buffered.start(0) === 0) {
        const end = buffered.end(0)
        if (Number.isFinite(end) && end >= duration) return { duration, end }
      }
    } catch { /* Unavailable or changing ranges cannot prove full coverage. */ }
  }

  // WebKitGTK can leave a completely buffered local video in LOADING.
  // Pin that range before canvas readback, then verify it after each read.
  function readState(quality: VideoPlaybackQuality): Coverage | 'idle' | undefined {
    if (readyToRead()) return 'idle'
    if (!stall && !video.error && video.playbackRate === 1 && quality.corruptedVideoFrames === 0 &&
        video.readyState === video.HAVE_FUTURE_DATA && video.networkState === video.NETWORK_LOADING) {
      return completeBuffer()
    }
  }

  function sameFrame(position: number, before: VideoPlaybackQuality, state: Coverage | 'idle') {
    if (disposed || document.hidden || video.paused || video.seeking || video.ended ||
        video.currentTime !== position || !deliveredFrames(before)) return false
    const after = video.getVideoPlaybackQuality?.()
    if (!after || after.totalVideoFrames !== before.totalVideoFrames ||
        after.droppedVideoFrames !== before.droppedVideoFrames ||
        after.corruptedVideoFrames !== before.corruptedVideoFrames) return false
    const next = readState(after)
    if (state === 'idle' || next === 'idle') return next === state
    return next?.duration === state.duration && next.end === state.end
  }

  // Decode off-screen, inspect the *unletterboxed* image, then copy only
  // that exact checked frame. Transparent margins added by layout never count.
  function show(position = -1, quality?: VideoPlaybackQuality, started?: number): boolean | 'late' {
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
      const state = webKitGtk && shown && missedCallbacks && quality && readState(quality)
      const pixels = readPixels(context, width, height)
      let reason = transparency(pixels, shown)
      // Under load WebKitGTK may leave the cleared canvas untouched. Try
      // exactly one synchronous read of the same frame, never the next one.
      if (reason && state && quality && !pixels.some(Boolean) && sameFrame(position, quality, state)) {
        const second = readPixels(context, width, height)
        if (sameFrame(position, quality, state) && !transparency(second, true)) reason = ''
      }
      if (reason) {
        fail(reason, true)
        return false
      }
      // GTK can pin currentTime for a whole task while drawImage waits for
      // a later picture. If the read consumed the remaining interval at 1x,
      // keep the last verified canvas. Only the media clock can end a cut.
      if (webKitGtk && started !== undefined && Number.isFinite(endMs) &&
          performance.now() - started >= endMs - position * 1000) return 'late'
      paint(frame)
      if (disposed) return false
      if (!shown) remember(key)
      shown = true
      if (recoveringTail && video.currentTime < video.duration / 2) recoveringTail = false
      updated = performance.now()
      return true
    } catch {
      fail(shown ? interrupted : unavailable)
      return false
    }
  }

  // WebKitGTK can stop at the last frame without an ended event. Only the
  // existing fallback clock may recover this, once per proven restart.
  function stalledTail() {
    if (!wholeLoop || !missedCallbacks || recoveringTail) return false
    const position = video.currentTime
    const remaining = video.duration - position
    if (!(position > 0 && remaining >= 0 && remaining <= .25) || video.paused ||
        video.seeking || document.hidden || !readyToRead()) {
      tailPosition = -1
      return false
    }
    if (position !== tailPosition) {
      tailPosition = position
      tailSince = performance.now()
      return false
    }
    if (performance.now() - Math.max(tailSince, updated) < 1000 ||
        sampledFrame === undefined || sampledFrame !== deliveredFrames()) return false
    recoveringTail = true
    return true
  }

  function boundary() {
    if (disposed || nativeLoop) return false
    if (!video.ended && video.currentTime * 1000 < endMs && !stalledTail()) return false
    if (cut && cut.mode !== 'loop') {
      // Keep the last alpha-validated canvas. Never draw the next cut.
      stop()
      finished?.()
      return true
    }
    if (!video.seeking) {
      try { video.currentTime = seekTime } catch { fail('视频循环定位失败。'); return true }
      if (video.paused) void video.play().catch(() => fail('系统未允许视频播放。'))
    }
    return false
  }

  function deliveredFrames(quality = video.getVideoPlaybackQuality?.()) {
    if (!quality) return
    const frames = quality.totalVideoFrames - quality.droppedVideoFrames
    return Number.isSafeInteger(frames) && frames >= 0 ? frames : undefined
  }

  // WebKitGTK may send stalled for a fully buffered local loop (including
  // a cut) while still drawing. Give the existing clock one second to prove progress
  // with a different, alpha-checked frame. Repeated events cannot renew it.
  function stalled() {
    if (disposed) return
    if (webKitGtk && looping && missedCallbacks && shown && !document.hidden &&
        !video.paused && !video.seeking && !video.ended && !video.error &&
        video.networkState === video.NETWORK_LOADING && video.readyState >= video.HAVE_FUTURE_DATA &&
        performance.now() - updated < 1000) {
      try {
        const { currentTime } = video
        const frames = deliveredFrames()
        if (frames && completeBuffer()) {
          stall ??= { position: currentTime, frames, timer: window.setTimeout(() => fail(interrupted), 1000) }
          return
        }
      } catch { /* No reliable buffer or frame count. */ }
    }
    fail(interrupted)
  }

  function progress() {
    if (disposed || boundary() || videoCallback === undefined || video.paused || video.seeking || document.hidden) return
    // Some WebViews expose rVFC but never deliver it. Media time alone
    // advances between low-FPS frames. Require two more non-dropped frames
    // under one outstanding callback, and restart the count on loop resets.
    const frames = deliveredFrames()
    if (frames === undefined) return
    if (checkpoint === undefined || frames < checkpoint) checkpoint = frames
    if (frames - checkpoint < 2) return
    cancelPending()
    missedCallbacks = true
    tick()
  }

  function tick() {
    if (disposed || timer !== undefined || videoCallback !== undefined || document.hidden || boundary() || video.paused) return
    const started = performance.now()
    const position = video.currentTime
    if (!video.seeking && position * 1000 >= startMs && started - updated >= 1000 / 24) {
      const quality = missedCallbacks ? video.getVideoPlaybackQuality?.() : undefined
      const current = quality && deliveredFrames(quality)
      if (current === undefined || current !== sampledFrame) {
        const result = show(position, quality, started)
        if (!result) return
        if (result !== 'late') {
          if (stall && current && current !== stall.frames && position !== stall.position) {
            window.clearTimeout(stall.timer)
            stall = undefined
          }
          sampledFrame = current
        }
      }
    }
    if (!missedCallbacks && !shortCut && typeof video.requestVideoFrameCallback === 'function') {
      const id = video.requestVideoFrameCallback(() => {
        if (videoCallback !== id) return
        videoCallback = undefined
        checkpoint = undefined
        tick()
      })
      videoCallback = id
    } else {
      timer = window.setTimeout(() => {
        timer = undefined
        tick()
      }, 1000 / 24)
    }
  }

  async function start() {
    watchdog = window.setTimeout(() => fail('视频解码或启动超时。'), 5000)
    const cutStart = webKitGtk && startMs > 0 && Number.isInteger(startMs) ? startMs : undefined
    const cutEnd = webKitGtk && Number.isInteger(endMs) ? endMs : undefined
    const { bytes, offsetUs } = await readMedia(packId, assetId, false, cutStart, cutEnd)
    if (disposed) return
    video.muted = true
    video.loop = nativeLoop
    if (!nativeLoop) video.onended = boundary
    video.ontimeupdate = progress
    video.playsInline = true
    video.preload = 'auto'
    video.onstalled = stalled
    video.onerror = () => fail(shown ? interrupted : unavailable, !shown)
    // Some WebViews fire loadeddata before the paused first frame is
    // available to drawImage. Give the compositor its next turn, keeping
    // playback paused so the first frame still has to pass the alpha test.
    const checkFirst = () => {
      if (!show()) return
      void video.play().then(() => {
        if (disposed) return
        window.clearTimeout(watchdog)
        video.onpause = cancelPending
        video.onplaying = tick
        ready(video)
        tick()
      }).catch(() => fail('系统未允许视频播放。'))
    }
    video.onloadeddata = () => {
      if (disposed) return
      video.onloadeddata = null
      if (!(startMs >= 0 && startMs < endMs) || (Number.isFinite(video.duration) &&
        (startMs >= video.duration * 1000 || (cut?.outMs !== undefined && endMs > video.duration * 1000 + 1)))) {
        fail('视频裁剪范围无效。')
        return
      }
      const check = () => {
        if (disposed) return
        video.onseeked = null
        if (typeof video.requestVideoFrameCallback === 'function') {
          firstFrame = window.requestAnimationFrame(checkFirst)
        } else checkFirst()
      }
      if (startMs > 0) {
        // Never change the logical interval or skip a frame at the tail.
        const target = (startMs + offsetUs / 1000) / 1000
        if (target < video.duration && target < endMs / 1000) seekTime = target
        video.onseeked = check
        try { video.currentTime = seekTime } catch { fail('视频无法定位到剪入点。') }
      } else check()
    }
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }))
    video.load()
  }
  void start().catch(() => fail('无法读取视频副本。'))
  return stop
}
