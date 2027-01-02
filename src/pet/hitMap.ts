import { useEffect, useLayoutEffect, type RefObject } from 'react'
import type { Desktop } from '../desktop'
import type { RenderFrame } from '../appearance/frame'
import { belowShoulder, peekMask } from './peekGeometry'
import { canvasInverse, inside } from './gesture'
import { maxEndpoints, maxPhysicalWords, packBitmap, packColumns, packRows, sameRow, type PackedMask } from './maskRuns'
import { frameAlpha, getFrame, hitThreshold, observeFrameGeometry, paintGeneration, releasePixels, retainedPixels } from '../appearance/frame'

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

function addCanvas(span: (y: number, l: number, r: number) => void | false, width: number, height: number, canvas: Box,
  image?: Pixels | ReturnType<typeof frameAlpha>, frame?: RenderFrame, peek?: ReturnType<typeof peekMask>,
  inverse?: ReturnType<typeof canvasInverse>, meter?: { scanned: number }) {
  if (!canvas.width || !canvas.height) return
  const rect = frame?.rect
  const alpha = image && 'alpha' in image ? image.alpha : undefined
  const rgba = image && 'data' in image ? image.data : undefined
  const right = Math.min(width, Math.ceil(canvas.left + canvas.width))
  const bottom = Math.min(height, Math.ceil(canvas.top + canvas.height))
  // Untransformed 1:1 surfaces can scan contiguous alpha bytes without
  // converting every pixel centre to and from normalized coordinates.
  if (alpha && image && !inverse && !peek?.clip && rect?.x === 0 && rect.y === 0 &&
      rect.width === 1 && rect.height === 1 && Number.isInteger(canvas.left) && Number.isInteger(canvas.top) &&
      image.width === canvas.width && image.height === canvas.height) {
    const left = Math.max(0, canvas.left)
    for (let y = Math.max(0, canvas.top); y < bottom; y++) {
      if (meter) meter.scanned += Math.max(0, right - left)
      const base = (y - canvas.top) * image.width - canvas.left
      let x = left
      while (x < right) {
        while (x < right && alpha[base + x]! < hitThreshold) x++
        const start = x
        while (x < right && alpha[base + x]! >= hitThreshold) x++
        if (x > start && span(y, start, x) === false) return false
      }
    }
    return
  }
  for (let y = Math.max(0, Math.floor(canvas.top)); y < bottom; y++) {
    const hy = (y + 0.5 - canvas.top) / canvas.height
    if (hy < 0 || hy >= 1) continue
    if (meter) meter.scanned += Math.max(0, right - Math.max(0, Math.floor(canvas.left)))
    let start = -1
    for (let x = Math.max(0, Math.floor(canvas.left)); x < right; x++) {
      const hx = (x + 0.5 - canvas.left) / canvas.width
      const u = inverse ? .5 + inverse.a * (hx - .5) + inverse.c * (hy - .5) : hx
      const v = inverse ? .5 + inverse.b * (hx - .5) + inverse.d * (hy - .5) : hy
      const row = image ? Math.floor(v * image.height) * image.width : 0
      const i = image ? row + Math.floor(u * image.width) : 0
      const hit = u >= 0 && u < 1 && v >= 0 && v < 1 && (!rect || inside(rect, u, v)) &&
        (!peek?.clip || !belowShoulder(peek.clip, u, v)) &&
        (alpha ? alpha[i]! : rgba ? rgba[4 * i + 3]! : frame!.alphaAt(u, v)) >= hitThreshold
      if (hit && start < 0) start = x
      if (!hit && start >= 0) {
        if (span(y, start, x) === false) return false
        start = -1
      }
    }
    if (start >= 0 && span(y, start, right) === false) return false
  }
}

export function maskRows(width: number, height: number, image: ImageData, canvas: Box) {
  const mask = Array.from({ length: height }, (): number[] => [])
  addCanvas((y, l, r) => merge(mask[y]!, l, r), width, height, canvas, image)
  return mask
}

type Meter = { hits: number; projections: number; scanned: number }
type Projection = { key: string; rows: Map<number, number[]>; deviceEndpoints: number }
type Group = {
  width: number; height: number; scale: 1 | 2; overflow: boolean; layers: Map<HTMLCanvasElement, Projection>
  rows: number[][]; logical?: number[][]; runs?: PackedMask
}
const groups = new WeakMap<HTMLElement, Group>()

// The centre of a CSS cell in a 2x map is at (2x + 1, 2y + 1). Reduce
// unusually fragmented spans without re-reading or reprojecting a canvas.
function logicalCentres(rows: number[][]) {
  return Array.from({ length: rows.length / 2 }, (_, y) => {
    const row = rows[2 * y + 1]!, logical: number[] = []
    for (let i = 0; i < row.length; i += 2) {
      const l = row[i]! >> 1, r = row[i + 1]! >> 1
      if (l === r) continue
      if (logical.at(-1) === l) logical[logical.length - 1] = r
      else logical.push(l, r)
    }
    return logical
  })
}

function retire(element: HTMLElement) {
  groups.delete(element)
  for (const canvas of element.querySelectorAll('canvas')) {
    const frame = getFrame(canvas)
    if (frame) releasePixels(frame)
  }
}

// The optional meter is for synthetic measurements only. The cache holds
// one projection per current canvas, never a history of positions.
export function readMask(element: HTMLElement, meter?: Meter, scale: 1 | 2 = 1) {
  const canvases = element.querySelectorAll('canvas')
  const cached = groups.get(element)
  // An oversized group had to restart at CSS scale. While a sampled layer
  // still shows its old pixels, use that same pass and its normal key checks.
  // A fresh paint, clear or detachment allows device sampling again.
  if (scale === 2 && cached?.overflow) {
    for (const canvas of canvases) {
      if (cached.layers.has(canvas) && retainedPixels(canvas)) return projectMask(element, canvases, meter, 'overflow')
    }
  }
  return projectMask(element, canvases, meter, scale)
}

function projectMask(element: HTMLElement, canvases: NodeListOf<HTMLCanvasElement>, meter: Meter | undefined,
  mode: 1 | 2 | 'overflow'): number[][] {
  const scale = mode === 2 ? 2 : 1
  const width = element.clientWidth * scale, height = element.clientHeight * scale
  const cached = groups.get(element)
  const old = cached?.width === width && cached.height === height && cached.scale === scale ? cached : undefined
  const layers = new Map<HTMLCanvasElement, Projection>()
  const dirty = new Set<number>()
  const mark = (projection?: Projection) => projection?.rows.forEach((_, y) => dirty.add(y))
  // Also cap the *unmerged* device projections. Many overlapping copies
  // could otherwise hold a full checkerboard each before the IPC limit applies.
  let projected = 0
  for (const canvas of canvases) {
    const css = canvas.getBoundingClientRect()
    const box = scale === 1 ? css : {
      left: css.left * scale, top: css.top * scale, width: css.width * scale, height: css.height * scale,
    }
    if (!box.width || !box.height || !canvas.width || !canvas.height) continue
    const frame = getFrame(canvas)
    // Omit the whole layer so stale spans disappear and lower copies remain
    // reachable. A confirmed still is republished without the placeholder.
    const held = frame === null ? retainedPixels(canvas) : undefined
    if ((!frame && !held) || frame?.placeholder) continue
    const generation = frame ? paintGeneration(frame) : held?.generation
    const peek = peekMask(canvas)
    const inverse = canvasInverse(canvas)
    const key = JSON.stringify([generation, canvas.width, canvas.height, globalThis.devicePixelRatio,
      box.left, box.top, box.width, box.height, frame?.rect ?? held?.rect, peek?.clip, inverse])
    const previous = old?.layers.get(canvas)
    if (generation !== undefined && previous?.key === key) {
      projected += previous.deviceEndpoints
      if (projected > maxEndpoints) return projectMask(element, canvases, meter, 'overflow')
      layers.set(canvas, previous)
      if (meter) meter.hits++
      continue
    }
    // No projection for this exact canvas, generation, layout and scale?
    // A retired player cannot be sampled again or grant a new interaction.
    if (!frame) continue
    const rows = new Map<number, number[]>()
    const begin = projected
    const complete = addCanvas((y, l, r) => {
      if (scale === 2) {
        projected += 2
        if (projected > maxEndpoints) return false
      }
      const row = rows.get(y)
      if (row) row.push(l, r)
      else rows.set(y, [l, r])
    }, width, height, box, frameAlpha(frame), frame, peek, inverse, meter)
    if (complete === false) return projectMask(element, canvases, meter, 'overflow')
    if (meter) meter.projections++
    const projection = { key, rows, deviceEndpoints: projected - begin }
    layers.set(canvas, projection)
    mark(previous)
    mark(projection)
  }
  old?.layers.forEach((layer, canvas) => { if (!layers.has(canvas)) mark(layer) })
  // Never mutate a previous IPC payload, even if a slow write is in flight.
  const rows = old ? dirty.size ? old.rows.slice() : old.rows : Array.from({ length: height }, (): number[] => [])
  for (const y of dirty) {
    const row: number[] = []
    for (const projection of layers.values()) {
      const spans = projection.rows.get(y)
      if (spans) for (let i = 0; i < spans.length; i += 2) merge(row, spans[i]!, spans[i + 1]!)
    }
    rows[y] = row
  }
  let logical = old?.logical, runs = old?.runs
  if (dirty.size) {
    let endpoints = 0
    for (const row of rows) {
      endpoints += row.length
      if (endpoints > maxEndpoints) throw Error('透明命中行超出宿主上限')
    }
    const dense = scale === 2 && endpoints > maxPhysicalWords
    runs = dense ? packRows(rows) ?? packColumns(rows, width) ?? packBitmap(rows, width, endpoints) : undefined
    logical = dense && !runs ? logicalCentres(rows) : undefined
  }
  groups.set(element, { width, height, scale, overflow: mode === 'overflow', layers, rows, logical, runs })
  return logical ?? rows
}

// Keep one native write in flight per window. A slow update from a previous
// layout must not finish after the current mask. Discard intermediate frames.
interface Write { rows: number[][]; scale?: 2; rowCounts?: number[]; columnHeight?: number; bitmapWidth?: number; failed: () => void }
const writes = new WeakMap<NonNullable<Desktop['setMask']>, Write>()
const mountedSurfaces = new WeakMap<NonNullable<Desktop['setMask']>, HTMLElement>()

export async function publishMask(host: Desktop, rows: number[][], failed: () => void, scale?: 2, rowCounts?: number[], columnHeight?: number, bitmapWidth?: number) {
  const write = host.setMask
  if (!write) return
  const pending = writes.has(write)
  let next: Write | undefined = { rows, failed, scale, rowCounts, columnHeight, bitmapWidth }
  writes.set(write, next)
  if (pending) return
  while (next) {
    try {
      if (next.bitmapWidth) await write(next.rows, next.scale, undefined, undefined, next.bitmapWidth)
      else if (next.columnHeight) await write(next.rows, next.scale, undefined, next.columnHeight)
      else if (next.rowCounts) await write(next.rows, next.scale, next.rowCounts)
      else if (next.scale) await write(next.rows, next.scale)
      else await write(next.rows)
    }
    catch { if (writes.get(write) === next) next.failed() }
    if (writes.get(write) === next) writes.delete(write)
    next = writes.get(write)
  }
}

function sameMask(a: number[][], b: number[][]) {
  return a === b || a.length === b.length && a.every((row, y) => sameRow(row, b[y]!))
}

// Display-only overlays need CSS bounds. Reserve every covered cell for
// layout only. Native input always receives the unmodified per-pixel spans.
const silhouettes = new WeakMap<HTMLElement, { rows: number[][]; scale?: 2 }>()
export function silhouette(root: HTMLElement) {
  const image = silhouettes.get(root)
  if (!image?.scale) return image?.rows
  const css = Array.from({ length: image.rows.length / 2 }, (): number[] => [])
  image.rows.forEach((row, y) => {
    for (let i = 0; i < row.length; i += 2) merge(css[y >> 1]!, row[i]! >> 1, (row[i + 1]! + 1) >> 1)
  })
  return css
}
export const silhouetteChange = 'fairy-silhouette'

const rechecking = new WeakSet<Desktop>()

// A WebView still receiving input can notice the first move into a hole
// before the native polling tick. Never post coordinates, suppress hover or
// ask the OS to redirect a button event. Native code rechecks the live point.
function observeCrossing(host: Desktop, root: HTMLElement) {
  const refresh = host.recheckMask
  if (!refresh) return
  let inside = false
  let last = -Infinity
  const request = async () => {
    rechecking.add(host)
    try { await refresh() }
    catch { /* The periodic observer remains authoritative if a hint fails. */ }
    finally { rechecking.delete(host) }
  }
  const reset = () => { inside = false }
  const leave = (e: PointerEvent) => { if (e.pointerType === 'mouse' && !e.relatedTarget) reset() }
  const move = (e: PointerEvent) => {
    if (document.hidden || e.pointerType !== 'mouse' || !e.isPrimary || e.buttons !== 0
      || (e.type === 'pointerover' && e.relatedTarget)) return
    const row = silhouettes.get(root)?.rows[Math.floor(e.clientY)]
    if (!row || !(e.clientX >= 0 && e.clientX < (groups.get(root)?.width ?? 0))) return reset()
    // At an opaque pixel the number of endpoints at or before x is odd.
    let low = 0, high = row.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (row[mid]! <= e.clientX) low = mid + 1
      else high = mid
    }
    if (low % 2) return reset()
    if (inside) return
    inside = true
    const now = performance.now()
    // Crossing many one-pixel gaps must not flood the bridge.
    if (rechecking.has(host) || now - last < 16) return
    last = now
    void request()
  }
  const options = { capture: true, passive: true }
  window.addEventListener('pointerover', move, options)
  window.addEventListener('pointermove', move, options)
  window.addEventListener('pointerout', leave, options)
  window.addEventListener('blur', reset)
  return () => {
    window.removeEventListener('pointerover', move, true)
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerout', leave, true)
    window.removeEventListener('blur', reset)
  }
}

export function useHitMap(
  host: Desktop | undefined,
  root: RefObject<HTMLElement | null>,
  layout: string,
  compatible: boolean,
  reportFailure: () => void,
  maxScale?: 2,
) {
  // React mounts the replacement's layout effects before retiring the old
  // passive effects. A solo service refresh can also replace the host object
  // while keeping the same window and mask writer.
  useLayoutEffect(() => {
    const write = host?.setMask, element = root.current
    if (!write || !element || compatible) return
    mountedSurfaces.set(write, element)
    return () => {
      if (mountedSurfaces.get(write) === element) mountedSurfaces.delete(write)
    }
  }, [host, compatible, root])
  useEffect(() => {
    if (!host?.setMask || compatible) return
    const write = host.setMask
    const element = root.current
    const stop = element && observeCrossing(host, element)
    return () => {
      stop?.()
      if (element) retire(element)
      // [] enables ordinary input for a real exit or error controls. During a
      // handoff, keep the window transparent until its successor paints.
      const next = mountedSurfaces.get(write)
      const blank = next ? Array.from({ length: next.clientHeight || 1 }, () => []) : []
      void publishMask(host, blank, () => {})
    }
  }, [host, compatible, root])
  useEffect(() => {
    if (!host?.setMask || compatible) return
    let live = true
    let frame = 0
    // An animation may change colours or move a sprite within its sheet
    // while leaving the projected desktop silhouette exactly the same.
    let previous: { rows: number[][]; scale?: 2 } | undefined
    const send = (rows: number[][], scale?: 2, runs?: PackedMask) => {
      if (!live || (previous && previous.scale === scale && sameMask(previous.rows, rows))) return
      previous = { rows, scale }
      if (element) {
        silhouettes.set(element, previous)
        element.dispatchEvent(new Event(silhouetteChange))
      }
      // Only the native payload is packed. Layout and equality use the full rows.
      void publishMask(host, runs?.rows ?? rows, () => {
        if (previous?.rows === rows) previous = undefined
        if (live) reportFailure()
      }, scale, runs?.rowCounts, runs?.columnHeight, runs?.bitmapWidth)
    }
    const sample = () => {
      if (!live || frame || document.hidden) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!live || !root.current || document.hidden) return
        try {
          // GTK expands each logical cell to a whole 2 × 2 input square.
          // Sample X11 pixels directly when they fit the existing IPC bounds.
          const node = root.current
          const physical = maxScale === 2 && window.devicePixelRatio === 2 &&
            node.clientWidth <= 8192 && node.clientHeight <= 8192
          const rows = readMask(node, undefined, physical ? 2 : 1)
          if (physical && rows.length === node.clientHeight * 2) send(rows, 2, groups.get(node)?.runs)
          else send(rows)
        } catch {
          retire(root.current)
          // Never keep a stale cut-out if the current frame can't be read.
          send([])
        }
      })
    }
    const visibility = () => {
      if (!document.hidden) return sample()
      cancelAnimationFrame(frame)
      frame = 0
      if (element) retire(element)
      // [] enables error controls. Keep the hidden surface transparent until
      // the first frame after restore, even if it was hidden before sampling.
      const height = element?.clientHeight || previous?.rows.length || 1
      send(Array.from({ length: height }, () => []))
    }
    sample()
    const element = root.current
    const stop = element && observeFrameGeometry(element, sample)
    window.addEventListener('resize', sample)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      live = false
      // A layout effect can restart just because the action changed. The
      // window owner retires projections on replacement, hide and unmount.
      if (element) silhouettes.delete(element)
      cancelAnimationFrame(frame)
      stop?.()
      window.removeEventListener('resize', sample)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [host, root, layout, compatible, reportFailure, maxScale])
}
