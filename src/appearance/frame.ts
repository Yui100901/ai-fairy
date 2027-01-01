import { frameSample } from './diagnostics'
import type { Contact } from './atomic'
import type { Hotspot, Region, Rig } from './pack'
import type { SpatialProbe } from './spatial'

export const hitThreshold = 24

// rect and alphaAt refer to the whole target (0..1), including letterboxing.
// Regions are normalized within rect. Only the producing adapter reads pixels.
export interface RenderFrame {
  // Temporary video posters are display-only until playback or a final still.
  placeholder?: boolean
  fallback?: string
  flat?: {
    layers?: Rig
    catalogRevision?: number
    // An authored static pose still reports its media as a motion fallback.
    // Posters, substitutions and failed animation decodes have no such ID.
    stillAction?: string
    // A desktop reveal may keep its current, still-live pose if the next
    // cell would pull the marked grip out from under the pointer.
    keepHand?(sample: () => RenderFrame): boolean
    revealProgress?: number
    // Separate from the pose, prop and grip surfaces. Image-local coordinates.
    peekTouchAt?(x: number, y: number): { petId: string; revision: number; partId: string; hotspot: Hotspot } | undefined
    // Coordinates in the rig's unrotated reference image. Only the source
    // painter knows which action and absolute sheet frame are on screen.
    gripAt?(ids: readonly string[], x: number, y: number): Hotspot | undefined
  }
  localAt?(u: number, v: number): { x: number; y: number }
  hotspotAt?(u: number, v: number): Hotspot | undefined
  interaction?: { final?: boolean; request: string; selected: string; media: string; reason?: string; markers?: readonly Contact[] }
  project?(node: string): { x: number; y: number } | undefined
  spatial?: SpatialProbe
  aspect: number
  rect: { x: number; y: number; width: number; height: number }
  regions: readonly Region[]
  alphaAt(x: number, y: number): number
  mask?(): Pick<ImageData, 'width' | 'height' | 'data'>
  copyTo(destination: HTMLCanvasElement): void
}

export function canvasFrame(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D,
  aspect = 1, regions: readonly Region[] = []): RenderFrame {
  const width = Math.min(1, aspect)
  const height = Math.min(1, 1 / aspect)
  return {
    aspect, regions,
    rect: { x: (1 - width) / 2, y: (1 - height) / 2, width, height },
    alphaAt(x, y) {
      if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return 0
      return context.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data[3]!
    },
    mask: () => context.getImageData(0, 0, canvas.width, canvas.height),
    copyTo(destination) {
      const ctx = destination.getContext('2d')
      if (!ctx) throw new Error('无法复制画面')
      ctx.clearRect(0, 0, destination.width, destination.height)
      ctx.drawImage(canvas, 0, 0, destination.width, destination.height)
    },
  }
}

// An adapter may redraw into the same RenderFrame. Object identity alone
// cannot distinguish two paints. Copies publish the source generation.
interface Alpha {
  width: number
  height: number
  alpha: Uint8Array
  bounds?: RenderFrame['rect']
}

const paints = new WeakMap<RenderFrame, { owner: HTMLCanvasElement; generation: number; pixels?: Alpha }>()
let serial = 0
export function paintGeneration(frame: RenderFrame) { return paints.get(frame)?.generation }
export function releasePixels(frame: RenderFrame) {
  const paint = paints.get(frame)
  if (paint) paint.pixels = undefined
}

export function frameAlpha(frame: RenderFrame): Alpha | undefined {
  const paint = paints.get(frame)
  if (paint?.pixels) return paint.pixels
  const raw = frame.mask?.()
  if (!raw) return
  const { width, height, data } = raw
  const alpha = new Uint8Array(width * height)
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const value = data[i * 4 + 3] ?? 0
      alpha[i] = value
      if (value < hitThreshold) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = y
    }
  }
  const pixels = { width, height, alpha, bounds: right < left ? undefined : {
    x: left / width, y: top / height,
    width: (right + 1 - left) / width, height: (bottom + 1 - top) / height,
  } }
  // A frame being inspected before publication has no stable generation.
  if (paint) paint.pixels = pixels
  return pixels
}

export function pointAlpha(frame: RenderFrame, u: number, v: number) {
  const pixels = paints.get(frame)?.pixels
  if (!pixels) return frame.alphaAt(u, v)
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return 0
  return pixels.alpha[Math.floor(v * pixels.height) * pixels.width + Math.floor(u * pixels.width)]!
}

const frames = new WeakMap<HTMLCanvasElement, RenderFrame | null>()
export function getFrame(canvas: HTMLCanvasElement) {
  return frames.get(canvas)
}

// Geometry follows every committed paint, including the final held frame.
// Ordinary listeners still get only the rate-limited ready signal. Each
// change emits one event, so a geometry observer cannot count a paint twice.
const ready = 'fairy-frame-ready'
const paint = 'fairy-frame-paint'
export function observeFrameGeometry(element: HTMLElement, sync: () => void) {
  element.addEventListener(ready, sync, true)
  element.addEventListener(paint, sync, true)
  return () => {
    element.removeEventListener(ready, sync, true)
    element.removeEventListener(paint, sync, true)
  }
}

// A flat action switch can retire all interaction metadata while the same
// pixels remain on the canvas. Keep only a key for an already sampled mask,
// never a renderer, callback, hotspot or pixel buffer. Copies have their own
// lifetime, even after their source has retired its paint.
const flatPixels = new WeakMap<HTMLCanvasElement, { generation: number; rect: RenderFrame['rect'] }>()
export function retainedPixels(canvas: HTMLCanvasElement) {
  return frames.get(canvas) === null ? flatPixels.get(canvas) : undefined
}

export function invalidateFrame(canvas: HTMLCanvasElement, holdPixels: boolean, shared = false) {
  publish(canvas, null, shared || !!getFrame(canvas), shared, holdPixels)
}

// null explicitly invalidates a target while hidden, loading or retired.
export function setFrame(canvas: HTMLCanvasElement, frame: RenderFrame | null, signal = true, shared = false) {
  publish(canvas, frame, signal, shared, false)
}

function publish(canvas: HTMLCanvasElement, frame: RenderFrame | null, signal: boolean, shared: boolean, holdPixels: boolean) {
  frameSample(canvas, frame !== null)
  const previous = frames.get(canvas)
  if (!shared) {
    if (previous && previous !== frame && paints.get(previous)?.owner === canvas) paints.delete(previous)
    if (frame) paints.set(frame, { owner: canvas, generation: ++serial })
  }
  const generation = frame?.flat && !frame.placeholder && !frame.spatial ? paintGeneration(frame) : undefined
  const erased = !holdPixels && generation === undefined && flatPixels.delete(canvas)
  if (frame && generation !== undefined) flatPixels.set(canvas, { generation, rect: frame.rect })
  frames.set(canvas, frame)
  if (frame) {
    // Avoid serializing identical metadata on every animation tick.
    if (previous?.aspect !== frame.aspect) canvas.dataset.aspect = String(frame.aspect)
    if (previous?.regions !== frame.regions) canvas.dataset.regions = JSON.stringify(frame.regions)
  } else {
    delete canvas.dataset.aspect
    delete canvas.dataset.regions
  }
  // Expiry erases retained pixels when the logical frame is already null.
  if (signal || frame || previous || erased) canvas.dispatchEvent(new CustomEvent(signal ? ready : paint, { bubbles: true }))
}
