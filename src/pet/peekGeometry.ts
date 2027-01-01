import { frameAlpha, hitThreshold, paintGeneration, type RenderFrame } from '../appearance/frame'

type Side = 'left' | 'right'
type Clip = { left: number; right: number }
type Layout = { inset: number; clip?: Clip }
const masks = new WeakMap<HTMLCanvasElement, Layout>()

// Hand markers are normalized against the opaque content, including when
// individual poses have different transparent margins.
function hands(frame: RenderFrame, bounds: RenderFrame['rect']) {
  return (frame.interaction?.markers ?? []).flatMap(({ id, x, y }) => {
    if (!['hand', 'left-hand', 'right-hand'].includes(id) || x === undefined || y === undefined ||
      !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return []
    return [{ id, x: bounds.x + bounds.width * x, y: bounds.y + bounds.height * y }]
  })
}

// Only an actual, visible marker can anchor the transition. Never infer
// one from a rectangle, a substituted pose or a transparent pixel.
export function visibleHand(frame: RenderFrame, side: Side, id?: string, clip?: Clip, pixels?: ReturnType<typeof frameAlpha>) {
  if (frame.placeholder || !frame.flat || frame.interaction?.reason || !frame.interaction?.markers?.length) return
  try { pixels ??= frameAlpha(frame) } catch { return }
  if (!pixels?.bounds) return
  const { width, height, alpha, bounds } = pixels
  const visible = hands(frame, bounds).filter(p => (!id || p.id === id) &&
    p.x < 1 && p.y < 1 && !(clip && belowShoulder(clip, p.x, p.y)) &&
    alpha[Math.floor(p.y * height) * width + Math.floor(p.x * width)]! >= hitThreshold)
  const nearest = visible.sort((a, b) => side === 'right' ? b.x - a.x : a.x - b.x)[0]
  if (nearest) return { ...nearest, bounds, pixels }
}

export type VisibleHand = NonNullable<ReturnType<typeof visibleHand>>

// This selects a pose, never a hit target. A pointer on a nearby but
// disconnected strand of hair must not lock the hand across the gap.
export function overHand(hand: VisibleHand, x: number, y: number) {
  const { width, height, alpha } = hand.pixels
  const dx = x - hand.x, dy = y - hand.y
  if (!(x >= 0 && x < 1 && y >= 0 && y < 1) || Math.hypot(dx, dy) > 1 / 16) return false
  const steps = Math.max(1, Math.ceil(Math.hypot(dx * width, dy * height)))
  for (let i = 1; i <= steps; i++) {
    const col = Math.floor((hand.x + dx * i / steps) * width)
    const row = Math.floor((hand.y + dy * i / steps) * height)
    if (!(alpha[row * width + col]! >= hitThreshold)) return false
  }
  return true
}

// Legacy packs may declare only the head. While a real hand is aligned,
// confine its grip to the opaque runs through that marker, without giving
// the rest of the drawing a body region. The pointer still checks alpha.
const grips = new WeakMap<HTMLCanvasElement, {
  generation: number; left: number; right: number; top: number; bottom: number
}>()

export function setOpeningGrip(canvas: HTMLCanvasElement, frame?: RenderFrame, hand?: { x: number; y: number }) {
  grips.delete(canvas)
  if (!frame || !hand || !frame.regions.length || frame.regions.some(r => r.id !== 'head')) return
  const generation = paintGeneration(frame)
  const pixels = frameAlpha(frame)
  if (!pixels || generation === undefined) return
  const { width, height, alpha } = pixels
  const x = Math.floor(hand.x * width), y = Math.floor(hand.y * height)
  const opaque = (u: number, v: number) => alpha[v * width + u]! >= hitThreshold
  if (!(x >= 0 && x < width && y >= 0 && y < height && opaque(x, y))) return
  let left = x, right = x + 1, top = y, bottom = y + 1
  while (left > 0 && opaque(left - 1, y)) left--
  while (right < width && opaque(right, y)) right++
  while (top > 0 && opaque(x, top - 1)) top--
  while (bottom < height && opaque(x, bottom)) bottom++
  grips.set(canvas, { generation, left: left / width, right: right / width, top: top / height, bottom: bottom / height })
}

export function onOpeningGrip(canvas: HTMLCanvasElement, frame: RenderFrame, x: number, y: number) {
  const grip = grips.get(canvas)
  return grip && grip.generation === paintGeneration(frame) &&
    x >= grip.left && x < grip.right && y >= grip.top && y < grip.bottom
}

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

  let pixels: ReturnType<typeof frameAlpha>
  try { pixels = frameAlpha(frame) } catch { return { inset: 0 } }
  const bounds = pixels?.bounds
  const full = { inset: bounds ? right ? 1 - bounds.x - bounds.width : bounds.x : 0 }
  if (!head || !valid(head)) return full
  const x = rect.x + rect.width * head.x
  const y = rect.y + rect.height * head.y
  const w = rect.width * head.width, h = rect.height * head.height
  const face = right ? 1 - x - w : x
  if (!pixels || !bounds) return full

  // A valid rectangle in the manifest may belong to a different pose. Do
  // not turn an empty, stale or tiny region into an invisible grab target.
  const { width, height, alpha } = pixels
  const lastX = Math.min(width, Math.ceil((x + w) * width))
  const lastY = Math.min(height, Math.ceil((y + h) * height))
  let painted = 0
  const minimum = Math.max(1, Math.ceil(w * h * width * height / 32))
  for (let v = Math.floor(y * height); v < lastY && painted < minimum; v++) {
    for (let u = Math.floor(x * width); u < lastX; u++) {
      if (alpha[v * width + u]! >= hitThreshold) painted++
    }
  }
  if (painted < minimum) return full

  const pad = Math.max(1 / width, Math.min(w, h) / 10)
  let inset = face
  let bottom = y + h
  if (interaction?.selected.startsWith('interaction:edge-')) {
    for (const hand of hands(frame, bounds)) {
      inset = Math.min(inset, right ? 1 - hand.x : hand.x)
      bottom = Math.max(bottom, hand.y)
    }
  }

  // Keep the shoulder on the screen-edge side. The shared sloping boundary
  // hides the legs of a centred portrait without slicing across the face.
  const chin = Math.min(1, bottom + pad)
  const shoulder = Math.min(1, chin + h / 3)
  return {
    // A head region shared by several poses can extend into empty canvas.
    // Remove that padding even when it overlaps the authored safety margin.
    inset: Math.max(0, full.inset, inset - pad),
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
