import { contentBounds } from '../appearance/atomic'
import { hitThreshold, type RenderFrame } from '../appearance/frame'

type Side = 'left' | 'right'
type Clip = { left: number; right: number }
type Layout = { inset: number; clip?: Clip }
const masks = new WeakMap<HTMLCanvasElement, Layout>()

// All projections are in the unit square of the *painted canvas*, including
// transparent padding. Author head regions are relative to frame.rect, while
// a strip's hand contact is relative to its opaque content.
export function peekGeometry(side: Side, frame?: RenderFrame | null): Layout {
  if (!frame || frame.placeholder) return { inset: 0 }
  const right = side === 'right'
  const { rect, interaction } = frame
  const head = frame.regions.find(r => r.id === 'head')
  const valid = (r: typeof rect) => r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
    r.x + r.width <= 1 && r.y + r.height <= 1
  if (!valid(rect)) return { inset: 0 }

  let pixels: ReturnType<NonNullable<RenderFrame['mask']>> | undefined
  try { pixels = frame.mask?.() } catch { return { inset: 0 } }
  // Read the source at most once per alignment. Do not retain a pixel
  // buffer between animation ticks, or consult the previous outfit.
  const bounds = pixels && contentBounds({ ...frame, mask: () => pixels })
  const full = { inset: bounds ? right ? 1 - bounds.x - bounds.width : bounds.x : 0 }
  if (!head || !valid(head)) return full
  const x = rect.x + rect.width * head.x
  const y = rect.y + rect.height * head.y
  const w = rect.width * head.width, h = rect.height * head.height
  const face = right ? 1 - x - w : x
  if (!pixels || !bounds) return full

  // A valid rectangle in the manifest may belong to a different pose. Do
  // not turn an empty, stale or tiny region into an invisible grab target.
  const { width, height, data } = pixels
  const lastX = Math.min(width, Math.ceil((x + w) * width))
  const lastY = Math.min(height, Math.ceil((y + h) * height))
  let painted = 0
  const minimum = Math.max(1, Math.ceil(w * h * width * height / 32))
  for (let v = Math.floor(y * height); v < lastY && painted < minimum; v++) {
    for (let u = Math.floor(x * width); u < lastX; u++) {
      if (data[4 * (v * width + u) + 3]! >= hitThreshold) painted++
    }
  }
  if (painted < minimum) return full

  const pad = Math.max(1 / width, Math.min(w, h) / 10)
  let inset = face
  let bottom = y + h
  if (interaction?.selected.startsWith('interaction:edge-')) {
    for (const point of interaction.markers ?? []) {
      if (!['hand', 'left-hand', 'right-hand'].includes(point.id)) continue
      const { x: u, y: v } = point
      if (u === undefined || v === undefined || !(u >= 0 && u <= 1 && v >= 0 && v <= 1)) continue
      const grip = bounds.x + bounds.width * u
      inset = Math.min(inset, right ? 1 - grip : grip)
      bottom = Math.max(bottom, bounds.y + bounds.height * v)
    }
  }

  // Keep the shoulder on the screen-edge side. The shared sloping boundary
  // hides the legs of a centred portrait without slicing across the face.
  const chin = Math.min(1, bottom + pad)
  const shoulder = Math.min(1, chin + h / 3)
  return {
    inset: Math.max(0, inset - pad),
    clip: right ? { left: chin, right: shoulder } : { left: shoulder, right: chin },
  }
}

export function applyPeek(canvas: HTMLCanvasElement, layout?: Layout) {
  if (layout) masks.set(canvas, layout)
  else masks.delete(canvas)
  const clip = layout?.clip
  canvas.style.clipPath = clip ? 'polygon(0 0, 100% 0, 100% ' + clip.right * 100 + '%, 0 ' + clip.left * 100 + '%)' : ''
}
export function peekMask(canvas: HTMLCanvasElement) { return masks.get(canvas) }

export function belowShoulder(clip: Clip, x: number, y: number) {
  return y >= clip.left + (clip.right - clip.left) * x
}
