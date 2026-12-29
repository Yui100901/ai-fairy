import { useEffect, type RefObject } from 'react'
import type { Desktop } from '../desktop'
import type { RenderFrame } from '../appearance/frame'
import { inside } from './gesture'
import { getFrame, hitThreshold } from '../appearance/frame'

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>
interface Box { left: number; top: number; width: number; height: number }

// Composite in CSS pixels and scan the union once. Reading the entire window
// once per copy would make the work grow quadratically with group size.
function addCanvas(mask: Uint8Array, width: number, height: number, canvas: Box,
  image?: Pixels, frame?: RenderFrame) {
  if (!canvas.width || !canvas.height) return
  const rect = frame?.rect
  const right = Math.min(width, Math.ceil(canvas.left + canvas.width))
  const bottom = Math.min(height, Math.ceil(canvas.top + canvas.height))
  for (let y = Math.max(0, Math.floor(canvas.top)); y < bottom; y++) {
    const v = (y + 0.5 - canvas.top) / canvas.height
    if (v < 0 || v >= 1) continue
    const row = image ? Math.floor(v * image.height) * image.width : 0
    for (let x = Math.max(0, Math.floor(canvas.left)); x < right; x++) {
      const u = (x + 0.5 - canvas.left) / canvas.width
      if (u < 0 || u >= 1 || (rect && !inside(rect, u, v))) continue
      const alpha = image ? image.data[(row + Math.floor(u * image.width)) * 4 + 3]! : frame!.alphaAt(u, v)
      if (alpha >= hitThreshold) mask[y * width + x] = 1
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
  addCanvas(mask, width, height, canvas, image)
  return spans(mask, width, height)
}

export function readMask(element: HTMLElement) {
  const { clientWidth: width, clientHeight: height } = element
  const mask = new Uint8Array(width * height)
  const cache = new Map<RenderFrame, Pixels>()
  for (const canvas of element.querySelectorAll('canvas')) {
    const box = canvas.getBoundingClientRect()
    if (!box.width || !box.height || !canvas.width || !canvas.height) continue
    const frame = getFrame(canvas)
    if (!frame) continue
    // A shared source only needs one bulk read for the entire group. Other
    // backends may choose to supply just the normalized hit function.
    const pixels = cache.get(frame) ?? frame.mask?.()
    if (pixels) cache.set(frame, pixels)
    addCanvas(mask, width, height, box, pixels, frame)
  }
  return spans(mask, width, height)
}

// Keep one native write in flight per window. A slow update from a previous
// layout must not finish after the current mask. Discard intermediate frames.
interface Write { rows: number[][]; failed: () => void }
const writes = new WeakMap<Desktop, Write>()

export async function publishMask(host: Desktop, rows: number[][], failed: () => void) {
  if (!host.setMask) return
  const pending = writes.has(host)
  let next: Write | undefined = { rows, failed }
  writes.set(host, next)
  if (pending) return
  while (next) {
    try { await host.setMask(next.rows) }
    catch { if (writes.get(host) === next) next.failed() }
    if (writes.get(host) === next) writes.delete(host)
    next = writes.get(host)
  }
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
    let live = true
    let frame = 0
    const send = (rows: number[][]) => {
      if (live) void publishMask(host, rows, () => { if (live) reportFailure() })
    }
    const sample = () => {
      if (!live || frame || document.hidden) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!live || !root.current || document.hidden) return
        try {
          send(readMask(root.current))
        } catch {
          // Never keep a stale cut-out if the current frame can't be read.
          send([])
        }
      })
    }
    const visibility = () => {
      if (!document.hidden) return sample()
      cancelAnimationFrame(frame)
      frame = 0
      send([])
    }
    sample()
    const element = root.current
    element?.addEventListener('fairy-frame-ready', sample)
    window.addEventListener('resize', sample)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      live = false
      cancelAnimationFrame(frame)
      element?.removeEventListener('fairy-frame-ready', sample)
      window.removeEventListener('resize', sample)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [host, root, layout, compatible, reportFailure])
}
