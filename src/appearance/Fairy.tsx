import { painted } from './frameMeter'
import { useLayoutEffect, useRef } from 'react'
import { drawFairy, type FairyProps } from './drawFairy'

const frameInterval = 1000 / 12

/** Presentation only. The surrounding control owns pointer and keyboard interactions. */
export function Fairy({ petId, pose, size, onPaint }: FairyProps & {
  onPaint?: (canvas: HTMLCanvasElement) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)

  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || !window.CanvasRenderingContext2D) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let timer: number | undefined
    let visible = true
    let started = performance.now()

    const paint = () => {
      window.clearTimeout(timer)
      if (!visible || document.hidden) return
      const pixels = Math.max(1, Math.round(size * window.devicePixelRatio))
      if (canvas.width !== pixels || canvas.height !== pixels) {
        canvas.width = pixels
        canvas.height = pixels
      }
      const time = reduced.matches ? 0 : (performance.now() - started) / 1000
      drawFairy(ctx, { petId, pose, size: pixels }, time)
      painted()
      onPaint?.(canvas)
      if (!reduced.matches) timer = window.setTimeout(paint, frameInterval)
    }

    const restart = () => {
      started = performance.now()
      paint()
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry || visible === entry.isIntersecting) return
      visible = entry.isIntersecting
      restart()
    })
    observer.observe(canvas)
    reduced.addEventListener('change', restart)
    document.addEventListener('visibilitychange', restart)
    window.addEventListener('resize', paint)
    paint()
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      observer.takeRecords()
      reduced.removeEventListener('change', restart)
      document.removeEventListener('visibilitychange', restart)
      window.removeEventListener('resize', paint)
    }
  }, [petId, pose, size, onPaint])

  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}
