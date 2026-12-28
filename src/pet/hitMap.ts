import { useEffect, type RefObject } from 'react'
import type { Desktop } from '../desktop'

interface Box { left: number; top: number; width: number; height: number }

// A row is a list of [start, end) spans in CSS pixels. Do not send an RGBA
// bitmap over IPC or mistake device pixels for logical window coordinates.
export function maskRows(width: number, height: number, image: ImageData, canvas: Box, badge: Box) {
  const rows: number[][] = []
  for (let y = 0; y < height; y++) {
    const row: number[] = []
    const cy = Math.floor((y + 0.5 - canvas.top) * image.height / canvas.height)
    let inSpan = false
    for (let x = 0; x < width; x++) {
      const cx = Math.floor((x + 0.5 - canvas.left) * image.width / canvas.width)
      const hit = x + 0.5 >= badge.left && x + 0.5 < badge.left + badge.width &&
        y + 0.5 >= badge.top && y + 0.5 < badge.top + badge.height ||
        cy >= 0 && cy < image.height && cx >= 0 && cx < image.width &&
          image.data[(cy * image.width + cx) * 4 + 3]! >= 24
      if (hit !== inSpan) {
        row.push(x)
        inSpan = hit
      }
    }
    if (inSpan) row.push(width)
    rows.push(row)
  }
  return rows
}

function readMask(element: HTMLElement) {
  const canvas = element.querySelector('canvas')
  const context = canvas?.getContext('2d')
  const badge = element.querySelector('.badge')
  if (!canvas || !context || !badge || !canvas.width || !canvas.height) return []
  return maskRows(element.clientWidth, element.clientHeight,
    context.getImageData(0, 0, canvas.width, canvas.height),
    canvas.getBoundingClientRect(), badge.getBoundingClientRect())
}

export function useHitMap(
  host: Desktop | undefined,
  root: RefObject<HTMLElement | null>,
  layout: string,
  compatible: boolean,
  reportFailure: () => void,
) {
  useEffect(() => {
    if (!host?.setMask || compatible) return
    let frame = 0
    const sample = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!root.current || document.hidden) return
        try {
          void host.setMask!(readMask(root.current)).catch(reportFailure)
        } catch {
          // Never keep a stale cut-out if the current frame can't be read.
          void host.setMask!([]).catch(reportFailure)
        }
      })
    }
    sample()
    const element = root.current
    element?.addEventListener('fairy-frame-ready', sample)
    window.addEventListener('resize', sample)
    document.addEventListener('visibilitychange', sample)
    return () => {
      cancelAnimationFrame(frame)
      element?.removeEventListener('fairy-frame-ready', sample)
      window.removeEventListener('resize', sample)
      document.removeEventListener('visibilitychange', sample)
    }
  }, [host, root, layout, compatible, reportFailure])
}
