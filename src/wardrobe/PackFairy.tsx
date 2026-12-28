import { painted } from '../pet/frameMeter'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Fairy } from '../pet/Fairy'
import { drawFairy, type FairyProps } from '../pet/drawFairy'
import { playVideo, type Choice } from './video'

interface FrameProps {
  packId: string
  action: string
  size: number
  preview?: string
  petId?: FairyProps['petId']
  listen?: boolean
  onNotice?: (message: string) => void
  fallback: ReactNode
}

// Only the native normalizer can supply PNG bytes. No URLs, scripts or paths
// from a third-party manifest are handed to the WebView.
async function decode(payload: string) {
  const raw = atob(payload)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}

interface Chunk {
  png: string | null
  videos?: Choice[]
  fps: number
  frames: number
  frameCount: number
  perStrip: number
  regions: { id: string; x: number; y: number; width: number; height: number }[]
}

interface Strip {
  bitmap: ImageBitmap
  frames: number
}

// Keep the visible strip and at most one decoded successor. In-flight requests
// from an old pose can finish, but cannot paint or resurrect its timer.
function play(canvas: HTMLCanvasElement, props: Omit<FrameProps, 'fallback'>, reduced: boolean,
  onFailure: () => void) {
  const { packId, action, size, preview } = props
  let disposed = false
  let stopVideo: (() => void) | undefined
  let timer: number | undefined
  let current: Strip | undefined
  let next: Promise<Strip | undefined> | undefined
  let lastSignal = -Infinity
  const read = (index: number) =>
    invoke<Chunk>('read_pack_chunk', { packId, action, index, reduced })

  function paint({ bitmap, frames }: { bitmap: ImageBitmap | HTMLCanvasElement; frames: number }, frame: number) {
    const context = canvas.getContext('2d')
    const w = bitmap.width / frames
    if (!context || !w || !bitmap.height || !Number.isInteger(w)) throw new Error('无法绘制形象')
    const edge = Math.max(1, Math.round(size * window.devicePixelRatio))
    if (canvas.width !== edge || canvas.height !== edge) {
      canvas.width = canvas.height = edge
    } else {
      context.clearRect(0, 0, edge, edge)
    }
    const scale = edge / Math.max(w, bitmap.height)
    const width = w * scale
    const height = bitmap.height * scale
    const x = (edge - width) / 2
    const y = (edge - height) / 2
    canvas.dataset.aspect = String(w / bitmap.height)
    if (frames === 1) context.drawImage(bitmap, x, y, width, height)
    else context.drawImage(bitmap, frame * w, 0, w, bitmap.height, x, y, width, height)
    painted()
    // Pixel hit maps are independent of the playback frame rate.
    const now = performance.now()
    if (now - lastSignal >= 250) {
      lastSignal = now
      canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
    }
  }

  async function load(chunk: Chunk) {
    if (disposed || !chunk?.png || !chunk.frames) return
    const bitmap = await decode(chunk.png)
    if (disposed) {
      bitmap.close()
      return
    }
    return { bitmap, frames: chunk.frames }
  }

  const prefetch = (index: number) => read(index).then(load).catch(() => undefined)
  const shutdown = () => {
    disposed = true
    stopVideo?.()
    window.clearTimeout(timer)
    current?.bitmap.close()
    void next?.then(strip => strip?.bitmap.close())
    current = next = undefined
  }

  async function start() {
    const original = preview ?? await invoke<string>('read_pack_frame', { packId, action })
    if (disposed) return
    // v1 single-pose copies only have the thumbnail. It is also our fallback
    // if an animation file is missing or an older native host has no chunk API.
    const first = await read(0).catch(() => undefined)
    if (disposed) return
    canvas.dataset.regions = JSON.stringify(first?.regions ?? [])

    const still = async () => {
      const bitmap = await decode(original)
      try {
        if (!disposed) paint({ bitmap, frames: 1 }, 0)
      } finally {
        bitmap.close()
      }
    }

    if (first?.videos?.length) {
      let movieStarted = false
      const notice = (message: string) => {
        if (disposed) return
        canvas.title = message
        props.onNotice?.(message)
      }
      const poster = async () => {
        if (original) return still()
        const context = canvas.getContext('2d')
        if (!context || disposed) return
        canvas.width = canvas.height = Math.max(1, Math.round(size * window.devicePixelRatio))
        canvas.dataset.aspect = '1'
        drawFairy(context, { petId: props.petId ?? 'codex', pose: 'idle', size: canvas.width }, 0)
        painted()
        canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
      }
      const fallback = (reason: string) => {
        if (disposed) return
        notice(reason + (original ? '已显示静态图。' : '已显示内置形象。') + '可在设置中换图。')
        if (movieStarted) {
          lastSignal = -Infinity
          void poster().catch(fail)
        }
      }
      await poster()
      if (disposed) return
      if (reduced) return fallback('已开启减少动态效果。')
      notice('正在检查视频首帧和透明背景…')
      stopVideo = playVideo({
        packId, action, choices: first.videos, listen: !!props.listen, notice, fallback,
        paint: bitmap => {
          if (disposed) return
          if (!movieStarted) lastSignal = -Infinity
          movieStarted = true
          paint({ bitmap, frames: 1 }, 0)
        },
      })
      return
    }
    if (!first?.png || reduced || first.frameCount < 2) return still()
    current = await load(first).catch(() => undefined)
    if (disposed) return
    if (!current) return still()

    const count = Math.ceil(first.frameCount / first.perStrip)
    const interval = 1000 / first.fps
    let deadline = performance.now()
    let index = 0
    let local = 0
    if (count > 1) next = prefetch(1)

    async function tick() {
      if (disposed || !current) return
      if (local === current.frames) {
        local = 0
        if (next) {
          const loaded = await next
          if (disposed) return
          next = undefined
          if (!loaded) {
            current.bitmap.close()
            current = undefined
            lastSignal = -Infinity
            return still()
          }
          index = (index + 1) % count
          if (count === 2) next = Promise.resolve(current)
          else {
            current.bitmap.close()
            next = prefetch((index + 1) % count)
          }
          current = loaded
        }
      }
      paint(current, local++)
      if (disposed) return
      deadline = Math.max(performance.now() + 1, deadline + interval)
      timer = window.setTimeout(() => void tick().catch(fail), Math.max(0, deadline - performance.now()))
    }
    await tick()
  }

  function fail() {
    if (disposed) return
    shutdown()
    onFailure()
  }
  void start().catch(fail)
  return shutdown
}

export function PackFrame({ packId, action, size, preview, petId, listen, onNotice, fallback }: FrameProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || failed) return
    let visible = true
    let active = true
    let stop: (() => void) | undefined
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const refresh = () => {
      stop?.()
      if (!active || !visible || document.hidden) return
      stop = play(canvas, { packId, action, size, preview, petId, listen, onNotice }, !!reduced?.matches, () => {
        onNotice?.('本地形象无法显示，可重新导入或选择其他图片。')
        setFailed(true)
        canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
      })
    }
    const observer = typeof IntersectionObserver === 'undefined' ? undefined :
      new IntersectionObserver(([entry]) => {
        if (!entry || visible === entry.isIntersecting) return
        visible = entry.isIntersecting
        refresh()
      })
    observer?.observe(canvas)
    reduced?.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('resize', refresh)
    refresh()
    return () => {
      active = false
      stop?.()
      reduced?.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('resize', refresh)
      observer?.disconnect()
    }
  }, [packId, action, preview, size, failed, petId, listen, onNotice])

  if (failed) return fallback
  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}

export function PackFairy({ packId, action, ...props }: FairyProps & { packId: string | null; action?: string }) {
  const builtin = <Fairy {...props} />
  if (!packId || !isTauri()) return builtin
  const requested = action ?? props.pose
  return <PackFrame key={packId + '/' + requested} packId={packId} action={requested}
    size={props.size} petId={props.petId} fallback={builtin} />
}
