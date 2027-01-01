import { CoveredPreviews } from './previewVisibility'
import { useContext, useLayoutEffect, useRef } from 'react'
import { getFrame, invalidateFrame, setFrame } from './frame'
import { painted } from './frameMeter'
import { createRenderer, type Handoff, type Registry, type RenderNotice, type VisualInput } from './renderer'

export interface SurfaceProps extends VisualInput {
  registry: Registry
  size: number
  listen?: boolean
  still?: boolean
  onNotice?: RenderNotice
  onModelFailure?: (reason: string) => void
  onPaint?: (canvas: HTMLCanvasElement) => void
  onInvalidate?: (holdPixels?: boolean) => void
}

// The DOM bridge owns environment observers. Adapters only own a generation
// of playback, so they never have to handle window or React lifetimes.
export function RenderSurface(props: SurfaceProps) {
  const { size, registry } = props
  const ref = useRef<HTMLCanvasElement>(null)
  const covered = useContext(CoveredPreviews)
  const latest = useRef({ ...props, covered })
  const sync = useRef<() => void>(undefined)

  useLayoutEffect(() => { latest.current = { ...props, covered } })
  useLayoutEffect(() => {
    const canvas = ref.current!
    let alive = true
    let lastSignal = -Infinity
    let expiry: number | undefined
    function cancelExpiry() {
      if (expiry !== undefined) window.clearTimeout(expiry)
      expiry = undefined
    }
    function invalidate(handoff?: Handoff) {
      const frame = getFrame(canvas)
      const waiting = expiry !== undefined
      // The surface, not the playback clock, owns the committed canvas.
      // Only a live exact peek may finish on the next paint. Never restore
      // an invalidated frame or re-announce the pose as a new paint.
      const cue = frame?.interaction
      const opening = typeof handoff === 'object' && !waiting && frame?.flat && !frame.placeholder
        && cue?.request === handoff.peek && cue.selected === cue.request && !cue.reason
      const keep = !!handoff && (waiting || !!frame && !frame.placeholder)
      if (keep) {
        if (!waiting) {
          const timer = window.setTimeout(() => {
            if (expiry === timer) invalidate()
          }, opening ? 120 : 400)
          expiry = timer
        }
        if (opening) return
      } else if (frame || waiting) {
        cancelExpiry()
        canvas.width = canvas.width
      }
      invalidateFrame(canvas, keep)
      if (frame || waiting && !keep) latest.current.onInvalidate?.(keep)
    }
    const controller = createRenderer(canvas, registry, {
      invalidate,
      frame(frame, force) {
        cancelExpiry()
        const now = performance.now()
        // A temporary poster can arrive just before the first usable video
        // frame. Never defer that transition behind the status throttle.
        const signal = force || now - lastSignal >= 250 || (!frame.placeholder && !!getFrame(canvas)?.placeholder)
        if (signal) lastSignal = now
        setFrame(canvas, frame, signal)
        painted()
        latest.current.onPaint?.(canvas)
      },
      notice(message, ...phase) {
        canvas.title = message
        latest.current.onNotice?.(message, ...phase)
      },
      modelFailure(reason) { latest.current.onModelFailure?.(reason) },
      terminal(reason) {
        canvas.title = reason
        latest.current.onNotice?.(reason)
      },
    })
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let resolution: MediaQueryList | undefined
    let ratio = 0
    let visible = true
    let suspended = false
    let observer: IntersectionObserver | undefined
    let observedSize: number | undefined
    const refresh = () => {
      if (!alive) return
      const value = latest.current
      const dpr = window.devicePixelRatio || 1
      if (ratio !== dpr) {
        resolution?.removeEventListener('change', refresh)
        ratio = dpr
        resolution = window.matchMedia?.(`(resolution: ${ratio}dppx)`)
        resolution?.addEventListener('change', refresh)
      }
      if (typeof IntersectionObserver !== 'undefined' && observedSize !== value.size) {
        observer?.disconnect()
        observedSize = value.size
        const next = new IntersectionObserver(entries => {
          // A quick move between monitors can batch both edges of this target.
          const entry = entries.at(-1)
          if (!entry || observer !== next || !alive || visible === entry.isIntersecting) return
          visible = entry.isIntersecting
          refresh()
        })
        observer = next
        observer.observe(canvas)
      }
      const show = visible && !suspended && !document.hidden && !(value.covered && value.packId)
      if (!show) controller.visible(false)
      if (!value.listen || value.purpose !== 'wardrobe') controller.listen(false)
      controller.update(value, { size: value.size, dpr, reduced: !!value.still || !!reduced?.matches })
      if (show) controller.visible(true)
      if (value.listen && value.purpose === 'wardrobe') controller.listen(true)
    }
    function suspend() {
      suspended = true
      controller.visible(false)
    }
    function resume() {
      suspended = false
      refresh()
    }
    document.addEventListener('freeze', suspend)
    document.addEventListener('resume', resume)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    sync.current = refresh
    reduced?.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('resize', refresh)
    return () => {
      alive = false
      document.removeEventListener('freeze', suspend)
      document.removeEventListener('resume', resume)
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', resume)
      sync.current = undefined
      observer?.disconnect()
      reduced?.removeEventListener('change', refresh)
      resolution?.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('resize', refresh)
      controller.dispose()
    }
  }, [registry])
  useLayoutEffect(() => { sync.current?.() })

  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}
