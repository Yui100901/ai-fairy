import { useLayoutEffect, useRef } from 'react'
import { drawFairy, type FairyProps } from './drawFairy'

const frameInterval = 1000 / 12

/** Presentation only. The surrounding control owns pointer and keyboard interactions. */
export function Fairy({ petId, pose, size }: FairyProps) {
  const ref = useRef<HTMLCanvasElement>(null)

  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || !window.CanvasRenderingContext2D) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let timer: number | undefined
    let visible = true
    const started = performance.now()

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
      if (!reduced.matches) timer = window.setTimeout(paint, frameInterval)
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry || visible === entry.isIntersecting) return
      visible = entry.isIntersecting
      paint()
    })
    observer.observe(canvas)
    reduced.addEventListener('change', paint)
    document.addEventListener('visibilitychange', paint)
    window.addEventListener('resize', paint)
    paint()
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      observer.takeRecords()
      reduced.removeEventListener('change', paint)
      document.removeEventListener('visibilitychange', paint)
      window.removeEventListener('resize', paint)
    }
  }, [petId, pose, size])

  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}
