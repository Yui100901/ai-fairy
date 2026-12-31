import { useEffect, type RefObject } from 'react'
import type { Desktop } from '../desktop'
import type { RenderFrame } from '../appearance/frame'
import { belowShoulder, peekMask } from './peekGeometry'
import { canvasInverse, inside } from './gesture'
import { getFrame, hitThreshold, observeFrameGeometry } from '../appearance/frame'

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>
interface Box { left: number; top: number; width: number; height: number }

// A group can span displays. Only rasterize occupied canvases and merge
// half-open spans in each row, never allocate a desktop-sized bitmap.
function merge(row: number[], left: number, right: number) {
  if (!row.length || row[row.length - 1]! < left) {
    row.push(left, right)
    return
  }
  let start = 0
  while (start < row.length && row[start + 1]! < left) start += 2
  let end = start
  while (end < row.length && row[end]! <= right) {
    left = Math.min(left, row[end]!)
    right = Math.max(right, row[end + 1]!)
    end += 2
  }
  row.splice(start, end - start, left, right)
}

function addCanvas(mask: number[][], width: number, height: number, canvas: Box,
  image?: Pixels, frame?: RenderFrame, peek?: ReturnType<typeof peekMask>, inverse?: ReturnType<typeof canvasInverse>) {
  if (!canvas.width || !canvas.height) return
  const rect = frame?.rect
  const right = Math.min(width, Math.ceil(canvas.left + canvas.width))
  const bottom = Math.min(height, Math.ceil(canvas.top + canvas.height))
  for (let y = Math.max(0, Math.floor(canvas.top)); y < bottom; y++) {
    const hy = (y + 0.5 - canvas.top) / canvas.height
    if (hy < 0 || hy >= 1) continue
    let start = -1
    for (let x = Math.max(0, Math.floor(canvas.left)); x < right; x++) {
      const hx = (x + 0.5 - canvas.left) / canvas.width
      const u = inverse ? .5 + inverse.a * (hx - .5) + inverse.c * (hy - .5) : hx
      const v = inverse ? .5 + inverse.b * (hx - .5) + inverse.d * (hy - .5) : hy
      const row = image ? Math.floor(v * image.height) * image.width : 0
      const hit = u >= 0 && u < 1 && v >= 0 && v < 1 && (!rect || inside(rect, u, v)) &&
        (!peek?.clip || !belowShoulder(peek.clip, u, v)) &&
        (image ? image.data[(row + Math.floor(u * image.width)) * 4 + 3]! : frame!.alphaAt(u, v)) >= hitThreshold
      if (hit && start < 0) start = x
      if (!hit && start >= 0) {
        merge(mask[y]!, start, x)
        start = -1
      }
    }
    if (start >= 0) merge(mask[y]!, start, right)
  }
}

export function maskRows(width: number, height: number, image: ImageData, canvas: Box) {
  const mask = Array.from({ length: height }, (): number[] => [])
  addCanvas(mask, width, height, canvas, image)
  return mask
}

export function readMask(element: HTMLElement) {
  const { clientWidth: width, clientHeight: height } = element
  const mask = Array.from({ length: height }, (): number[] => [])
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
    addCanvas(mask, width, height, box, pixels, frame, peekMask(canvas), canvasInverse(canvas))
  }
  return mask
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

function sameMask(a: number[][], b: number[][]) {
  return a.length === b.length && a.every((row, y) => {
    const other = b[y]!
    return row.length === other.length && row.every((x, i) => x === other[i])
  })
}

// Display-only consumers may observe the exact CSS silhouette already
// sampled for native input. No second readback or extra native messages.
const silhouettes = new WeakMap<HTMLElement, number[][]>()
export function silhouette(root: HTMLElement) { return silhouettes.get(root) }
export const silhouetteChange = 'fairy-silhouette'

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
    // An animation may change colours or move a sprite within its sheet
    // while leaving the projected desktop silhouette exactly the same.
    let previous: number[][] | undefined
    const send = (rows: number[][]) => {
      if (!live || (previous && sameMask(previous, rows))) return
      previous = rows
      if (element) {
        silhouettes.set(element, rows)
        element.dispatchEvent(new Event(silhouetteChange))
      }
      void publishMask(host, rows, () => {
        if (previous === rows) previous = undefined
        if (live) reportFailure()
      })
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
    const stop = element && observeFrameGeometry(element, sample)
    window.addEventListener('resize', sample)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      live = false
      if (element) silhouettes.delete(element)
      cancelAnimationFrame(frame)
      stop?.()
      window.removeEventListener('resize', sample)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [host, root, layout, compatible, reportFailure])
}
