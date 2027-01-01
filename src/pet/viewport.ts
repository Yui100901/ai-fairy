import { useLayoutEffect, useState } from 'react'
import type { Desktop } from '../desktop'

const dimensions = () => [window.innerWidth, window.innerHeight]

export function usePetViewport(watchScale?: Desktop['watchScale']) {
  const [viewport, setViewport] = useState(dimensions)
  useLayoutEffect(() => {
    let ratio = watchScale && window.devicePixelRatio
    const resize = () => {
      if (watchScale) ratio = window.devicePixelRatio
      setViewport(dimensions())
    }
    window.addEventListener('resize', resize)

    // WebKitGTK can leave resolution media queries idle when CSS dimensions
    // stay fixed. Wake one frame per window and let the surfaces reread DPR.
    let live = true
    let frame: number | undefined, stop: (() => void) | undefined
    const schedule = () => {
      if (!live || frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (live && ratio !== window.devicePixelRatio) resize()
      })
    }
    void watchScale?.(schedule).then(off => {
      if (!live) return off()
      stop = off
      // Catch a switch between initial render and listener registration.
      if (ratio !== window.devicePixelRatio) schedule()
    }).catch(() => {}) // Ordinary resize and resolution listeners remain active.
    return () => {
      live = false
      window.removeEventListener('resize', resize)
      if (frame !== undefined) cancelAnimationFrame(frame)
      stop?.()
    }
  }, [watchScale])
  return viewport
}
