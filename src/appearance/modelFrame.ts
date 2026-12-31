import { canvasFrame, hitThreshold, type RenderFrame } from './frame'
import type { Region } from './pack'

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>
const empty = { width: 0, height: 0, data: new Uint8ClampedArray() }
const blank = { x: 0, y: 0, width: 0, height: 0 }

// Project regions onto the visible silhouette, after skinning, animation,
// rotation, camera changes and viewport clipping. No skeleton is required.
function bounds({ data, width, height }: Pixels) {
  let left = width, top = height, right = 0, bottom = 0
  for (let y = 0; y < height; y++) {
    const row = y * width
    let first = 0
    while (first < width && data[(row + first) * 4 + 3]! < hitThreshold) first++
    if (first === width) continue
    let last = width - 1
    while (last > first && data[(row + last) * 4 + 3]! < hitThreshold) last--
    if (first < left) left = first
    if (last + 1 > right) right = last + 1
    if (y < top) top = y
    bottom = y + 1
  }
  if (!right) return blank
  return {
    x: left / width, y: top / height,
    width: (right - left) / width, height: (bottom - top) / height,
  }
}

// One lazy readback of the composited output per sampled frame. Static
// members and all copies share this cache, including alpha validation at
// startup. Retiring a frame severs access to the reused surface.
export function modelFrame(canvas: HTMLCanvasElement, output: CanvasRenderingContext2D, regions: readonly Region[]) {
  let source: RenderFrame | undefined = canvasFrame(canvas, output)
  let pixels: Pixels | undefined
  let rect: RenderFrame['rect'] | undefined
  const mask = () => pixels ??= source?.mask?.() ?? empty
  const frame: RenderFrame = {
    aspect: 1, regions, mask,
    get rect() { return rect ??= bounds(mask()) },
    alphaAt(u, v) {
      if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return 0
      const { data, width, height } = mask()
      return data[(Math.floor(v * height) * width + Math.floor(u * width)) * 4 + 3] ?? 0
    },
    copyTo(copy) { source?.copyTo(copy) },
  }
  return {
    frame,
    hasPixels() {
      // A translucent surface can still be visible below the hit threshold.
      const { data } = mask()
      for (let i = 3; i < data.length; i += 4) if (data[i]) return true
      return false
    },
    retire() {
      source = undefined
      pixels = empty
      rect = blank
    },
  }
}
