import { invoke, isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Fairy } from './Fairy'
import type { FairyProps } from './drawFairy'
import { painted } from './frameMeter'
import { decode, resolveAction, selectAsset, type Candidate, type Plan } from './pack'
import { playStrips } from './strips'
import { playSound, playVideo } from './video'

interface FrameProps {
  packId: string
  action: string
  size: number
  // The wardrobe can pin any candidate from a plan it already resolved.
  plan?: Plan
  candidate?: number
  listen?: boolean
  onPaint?: (canvas: HTMLCanvasElement) => void
  onNotice?: (message: string) => void
  fallback: ReactNode
}

function renderer(canvas: HTMLCanvasElement, size: number, onPaint?: FrameProps['onPaint']) {
  let lastSignal = -Infinity
  return (bitmap: ImageBitmap | HTMLCanvasElement, frames = 1, frame = 0, force = false) => {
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
    onPaint?.(canvas)
    // Pixel hit maps are independent of the playback frame rate. Always
    // resample when switching between a movie and its static fallback.
    const now = performance.now()
    if (force || now - lastSignal >= 250) {
      lastSignal = now
      canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
    }
  }
}

function play(canvas: HTMLCanvasElement, packId: string, size: number, plan: Plan, asset: Candidate,
  reduced: boolean, notice: (message: string) => void, failed: () => void, onPaint?: FrameProps['onPaint']) {
  let disposed = false
  let stopMotion: (() => void) | undefined
  let stopAudio: (() => void) | undefined
  let ready = false
  let listen = false
  let sync: HTMLVideoElement | undefined
  const paint = renderer(canvas, size, onPaint)
  const { assetId, hasAudio } = asset
  canvas.dataset.regions = JSON.stringify(plan.regions)
  const stillIds = new Set<number | null>()
  if (asset.kind !== 'video' || asset.hasPoster) stillIds.add(assetId)
  if (plan.posterAvailable) stillIds.add(null)
  if (plan.idleStillId != null) stillIds.add(plan.idleStillId)

  async function still() {
    for (const id of stillIds) {
      if (disposed) break
      try {
        const png = await invoke<string>('read_pack_still', { packId, assetId: id })
        if (disposed) break
        const bitmap = await decode(png)
        try {
          if (!disposed) paint(bitmap, 1, 0, true)
          return true
        } finally {
          bitmap.close()
        }
      } catch { /* Try the next approved static source, never a raw asset path. */ }
    }
    return false
  }

  function changeAudio(enabled: boolean) {
    listen = enabled
    if (disposed || !ready) return
    stopAudio?.()
    stopAudio = undefined
    if (listen && hasAudio) {
      notice('正在加载音轨…')
      stopAudio = playSound({ packId, assetId, notice }, sync)
    } else if (sync) {
      notice(hasAudio ? '透明视频正常，默认静音。' : '透明视频正常，此动作无音轨。')
    } else {
      notice('')
    }
  }

  function beginAudio(video?: HTMLVideoElement) {
    if (ready || disposed) return
    ready = true
    sync = video
    changeAudio(listen)
  }

  async function fallback(reason: string, initial?: boolean) {
    ready = false
    stopAudio?.()
    stopAudio = undefined
    const shown = initial ?? await still()
    if (disposed) return
    notice(reason + (shown ? '已显示静态图。' : '已显示内置形象。'))
    if (!shown) failed()
  }

  async function start() {
    if (asset.kind === 'video') {
      const poster = await still()
      if (disposed) return
      if (reduced) return fallback('已开启减少动态效果。', poster)
      let started = false
      notice('正在检查视频首帧和透明背景…')
      stopMotion = playVideo({
        packId, assetId, ready: beginAudio,
        fallback: reason => void fallback(reason, started ? undefined : poster),
        paint: frame => {
          if (disposed) return
          paint(frame, 1, 0, !started)
          started = true
        },
      })
    } else if (asset.kind === 'strip' && asset.frameCount > 1 && !reduced) {
      stopMotion = playStrips(packId, asset, (bitmap, frames, frame) => {
        paint(bitmap, frames, frame)
        beginAudio()
      }, () => void fallback('精灵图分片不可用。'))
    } else if (await still()) {
      beginAudio()
    } else if (!disposed) {
      notice('无法读取静态图，已显示内置形象。')
      failed()
    }
  }
  void start().catch(() => { if (!disposed) failed() })
  return {
    changeAudio,
    stop() {
      disposed = true
      stopMotion?.()
      stopAudio?.()
    },
  }
}

// A new action gets a fresh canvas. Visibility, scale and motion preference
// changes reuse its selection, without drawing a new random item.
function Surface({ packId, action, size, plan, candidate, listen, onNotice, onPaint, fallback, history }:
  FrameProps & { history: Map<string, number> }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const selected = useRef<Candidate | undefined>(undefined)
  const player = useRef<ReturnType<typeof play> | undefined>(undefined)
  const listening = useRef(false)

  // An audio-only change must never discard a playing video, refetch a
  // strip, or jump back to the first frame.
  useLayoutEffect(() => {
    listening.current = !!listen
    player.current?.changeAudio(!!listen)
  }, [listen])

  useLayoutEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (failed) {
      const retry = () => setFailed(false)
      reduced?.addEventListener('change', retry)
      return () => reduced?.removeEventListener('change', retry)
    }
    const canvas = ref.current
    if (!canvas) return
    let active = true
    let visible = true
    let generation = 0
    const refresh = async () => {
      if (!active) return
      const turn = ++generation
      player.current?.stop()
      player.current = undefined
      if (!visible || document.hidden) return
      const current = () => active && turn === generation
      const notice = (message: string) => {
        if (!current()) return
        canvas.title = message
        onNotice?.(message)
      }
      const fail = () => {
        if (!current()) return
        delete canvas.dataset.aspect
        setFailed(true)
        canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
      }
      notice('')
      try {
        const data = plan ?? await resolveAction(packId, action)
        if (!current()) return
        const asset = candidate === undefined
          ? selected.current ?? selectAsset(data, history)
          : data.candidates[candidate]
        if (!asset) throw new Error()
        selected.current = asset
        player.current = play(canvas, packId, size, data, asset, !!reduced?.matches, notice, fail, onPaint)
        player.current.changeAudio(listening.current)
      } catch {
        notice('本地形象无法显示，可重新导入或选择其他图片。')
        fail()
      }
    }
    const observer = typeof IntersectionObserver === 'undefined' ? undefined :
      new IntersectionObserver(([entry]) => {
        if (!entry || visible === entry.isIntersecting) return
        visible = entry.isIntersecting
        void refresh()
      })
    observer?.observe(canvas)
    reduced?.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('resize', refresh)
    void refresh()
    return () => {
      active = false
      player.current?.stop()
      player.current = undefined
      reduced?.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('resize', refresh)
      observer?.disconnect()
    }
  }, [packId, action, size, failed, plan, candidate, onNotice, onPaint, history])

  if (failed) return fallback
  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}

export function PackFrame(props: FrameProps) {
  const history = useMemo(() => new Map<string, number>(), [props.packId])
  return <Surface {...props} history={history} key={[props.packId, props.action, props.candidate].join('/')} />
}

export function PackFairy({ packId, action, ...props }: FairyProps & {
  packId: string | null; action?: string; onPaint?: FrameProps['onPaint']
}) {
  const builtin = <Fairy {...props} />
  if (!packId || !isTauri()) return builtin
  return <PackFrame packId={packId} action={action ?? props.pose} size={props.size} onPaint={props.onPaint} fallback={builtin} />
}
