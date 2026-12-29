import { useLayoutEffect, useRef, type ReactNode, useState } from 'react'
import { getFrame, setFrame } from './frame'
import { painted } from './frameMeter'
import { createRenderer, type Registry, type VisualInput } from './renderer'

export interface SurfaceProps extends VisualInput {
  registry: Registry
  size: number
  listen?: boolean
  onNotice?: (message: string) => void
  onPaint?: (canvas: HTMLCanvasElement) => void
  onInvalidate?: () => void
  fallback?: ReactNode
}

// The DOM bridge owns environment observers. Adapters only own a generation
// of playback, so they never have to handle window or React lifetimes.
export function RenderSurface(props: SurfaceProps) {
  const { size, registry } = props
  const ref = useRef<HTMLCanvasElement>(null)
  const latest = useRef(props)
  const sync = useRef<() => void>(undefined)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => {
    const canvas = ref.current!
    let alive = true
    let lastSignal = -Infinity
    const controller = createRenderer(canvas, registry, {
      invalidate() {
        const hadFrame = !!getFrame(canvas)
        if (hadFrame) canvas.width = canvas.width
        setFrame(canvas, null, hadFrame)
        if (hadFrame) latest.current.onInvalidate?.()
      },
      frame(frame, force) {
        const now = performance.now()
        const signal = force || now - lastSignal >= 250
        if (signal) lastSignal = now
        setFrame(canvas, frame, signal)
        painted()
        latest.current.onPaint?.(canvas)
      },
      notice(message) {
        if (!message) setFailed(false)
        canvas.title = message
        latest.current.onNotice?.(message)
      },
      terminal(reason) {
        canvas.title = reason
        latest.current.onNotice?.(reason)
        if (latest.current.fallback != null) setFailed(true)
      },
    })
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let resolution: MediaQueryList | undefined
    let ratio = 0
    let visible = true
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
        const next = new IntersectionObserver(([entry]) => {
          if (!entry || observer !== next || !alive || visible === entry.isIntersecting) return
          visible = entry.isIntersecting
          refresh()
        })
        observer = next
        observer.observe(canvas)
      }
      const show = visible && !document.hidden
      if (!show) controller.visible(false)
      if (!value.listen || value.purpose !== 'wardrobe') controller.listen(false)
      controller.update(value, { size: value.size, dpr, reduced: !!reduced?.matches })
      if (show) controller.visible(true)
      if (value.listen && value.purpose === 'wardrobe') controller.listen(true)
    }
    sync.current = refresh
    reduced?.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('resize', refresh)
    return () => {
      alive = false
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

  return <>
    <canvas ref={ref} aria-hidden="true" width={size} height={size}
      style={{ display: failed ? 'none' : 'block', width: size, height: size }} />
    {failed && props.fallback}
  </>
}
