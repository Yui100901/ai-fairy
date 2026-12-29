import { useEffect, type RefObject } from 'react'
import type { Desktop } from '../desktop'

interface Box { left: number; top: number; width: number; height: number }

// Composite in CSS pixels and scan the union once. Reading the entire window
// once per copy would make the work grow quadratically with group size.
function addCanvas(mask: Uint8Array, width: number, height: number, image: ImageData, canvas: Box) {
  if (!canvas.width || !canvas.height) return
  const right = Math.min(width, Math.ceil(canvas.left + canvas.width))
  const bottom = Math.min(height, Math.ceil(canvas.top + canvas.height))
  for (let y = Math.max(0, Math.floor(canvas.top)); y < bottom; y++) {
    const cy = Math.floor((y + 0.5 - canvas.top) * image.height / canvas.height)
    if (cy < 0 || cy >= image.height) continue
    for (let x = Math.max(0, Math.floor(canvas.left)); x < right; x++) {
      const cx = Math.floor((x + 0.5 - canvas.left) * image.width / canvas.width)
      if (cx >= 0 && cx < image.width && image.data[(cy * image.width + cx) * 4 + 3]! >= 24) {
        mask[y * width + x] = 1
      }
    }
  }
}

// Only [start, end) spans cross IPC. The mask excludes text, toys and quota.
function spans(mask: Uint8Array, width: number, height: number) {
  return Array.from({ length: height }, (_, y) => {
    const row: number[] = []
    let inSpan = false
    for (let x = 0; x < width; x++) {
      const hit = mask[y * width + x] === 1
      if (hit !== inSpan) {
        row.push(x)
        inSpan = hit
      }
    }
    if (inSpan) row.push(width)
    return row
  })
}

export function maskRows(width: number, height: number, image: ImageData, canvas: Box) {
  const mask = new Uint8Array(width * height)
  addCanvas(mask, width, height, image, canvas)
  return spans(mask, width, height)
}

export function readMask(element: HTMLElement) {
  const { clientWidth: width, clientHeight: height } = element
  const mask = new Uint8Array(width * height)
  for (const canvas of element.querySelectorAll('canvas')) {
    const box = canvas.getBoundingClientRect()
    if (!box.width || !box.height || !canvas.width || !canvas.height) continue
    const context = canvas.getContext('2d')
    if (!context) continue
    addCanvas(mask, width, height, context.getImageData(0, 0, canvas.width, canvas.height), box)
  }
  return spans(mask, width, height)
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
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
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
