import { frameSample } from './diagnostics'
import type { Contact } from './atomic'
import type { Hotspot, Region, Rig } from './pack'

export const hitThreshold = 24

// rect and alphaAt refer to the whole target (0..1), including letterboxing.
// Regions are normalized within rect. Only the producing adapter reads pixels.
export interface RenderFrame {
  // Temporary video posters do not count as playback.
  placeholder?: boolean
  fallback?: string
  flat?: {
    layers?: Rig
    catalogRevision?: number
    // Coordinates in the rig's unrotated reference image. Only the source
    // painter knows which action and absolute sheet frame are on screen.
    gripAt?(ids: readonly string[], x: number, y: number): Hotspot | undefined
  }
  localAt?(u: number, v: number): { x: number; y: number }
  hotspotAt?(u: number, v: number): Hotspot | undefined
  interaction?: { final?: boolean; request: string; selected: string; media: string; reason?: string; markers?: readonly Contact[] }
  project?(node: string): { x: number; y: number } | undefined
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

// null explicitly invalidates a target while hidden, loading or retired.
export function setFrame(canvas: HTMLCanvasElement, frame: RenderFrame | null, signal = true) {
  frameSample(canvas, frame !== null)
  const previous = frames.get(canvas)
  frames.set(canvas, frame)
  if (frame) {
    // Avoid serializing identical metadata on every animation tick.
    if (previous?.aspect !== frame.aspect) canvas.dataset.aspect = String(frame.aspect)
    if (previous?.regions !== frame.regions) canvas.dataset.regions = JSON.stringify(frame.regions)
  } else {
    delete canvas.dataset.aspect
    delete canvas.dataset.regions
  }
  if (signal || frame || previous) canvas.dispatchEvent(new CustomEvent(signal ? ready : paint, { bubbles: true }))
}
