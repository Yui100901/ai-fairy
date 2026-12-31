import type { RenderFrame } from '../appearance/frame'
import type { Hotspot, Region } from '../appearance/pack'
import { belowShoulder, peekMask } from './peekGeometry'
import { getFrame, hitThreshold, pointAlpha } from '../appearance/frame'

export type Zone = Region['id']

function region(r: Region) {
  return r && (r.id === 'head' || r.id === 'body') &&
    [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
    r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
    r.x + r.width <= 1 && r.y + r.height <= 1
}

export function inside({ x, y, width, height }: RenderFrame['rect'], u: number, v: number) {
  return u >= 0 && u < 1 && v >= 0 && v < 1 &&
    u >= x && u < x + width && v >= y && v < y + height
}

// Canvas and member boxes are squares. Their bounding rect already includes
// layout translations and zoom. Undo rotation/reflection in centred unit space
// for both the cursor and native mask, without reading CSS for each pixel.
export function canvasInverse(canvas: HTMLCanvasElement) {
  if (!canvas.ownerDocument?.defaultView) return
  let a = 1, b = 0, c = 0, d = 1
  for (const element of [canvas, canvas.parentElement]) {
    if (!element) continue
    const style = getComputedStyle(element)
    if (style.transform === 'scaleX(-1)') { a *= -1; c *= -1 }
    else if (style.transform && style.transform !== 'none' && typeof DOMMatrixReadOnly !== 'undefined') {
      const m = new DOMMatrixReadOnly(style.transform)
      ;[a, b, c, d] = [m.a * a + m.c * b, m.b * a + m.d * b, m.a * c + m.c * d, m.b * c + m.d * d]
    }
    if (style.rotate?.endsWith('deg')) {
      const angle = parseFloat(style.rotate) * Math.PI / 180
      const l = Math.cos(angle), r = Math.sin(angle)
      ;[a, b, c, d] = [l * a - r * b, r * a + l * b, l * c - r * d, r * c + l * d]
    }
  }
  if (a > 0 && d > 0 && b === 0 && c === 0) return
  const determinant = a * d - b * c
  const width = (Math.abs(a) + Math.abs(c)) / determinant
  const height = (Math.abs(b) + Math.abs(d)) / determinant
  return { a: d * width, b: -b * width, c: -c * height, d: a * height }
}

export function zoneAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): Zone | null {
  return touchPoint(canvas, clientX, clientY)?.zone ?? null
}

export function touchPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
  const bounds = canvas.getBoundingClientRect()
  if (!bounds.width || !bounds.height || !canvas.width || !canvas.height) return null
  const hx = (clientX - bounds.left) / bounds.width
  const hy = (clientY - bounds.top) / bounds.height
  try {
    const inv = canvasInverse(canvas)
    const u = inv ? .5 + inv.a * (hx - .5) + inv.c * (hy - .5) : hx
    const v = inv ? .5 + inv.b * (hx - .5) + inv.d * (hy - .5) : hy
    const frame = getFrame(canvas)
    const peek = peekMask(canvas)
    if (peek?.clip && belowShoulder(peek.clip, u, v)) return null
    // The native mask is sampled less frequently than animation frames.
    // Recheck the actual point before committing to a gesture.
    if (!frame || !inside(frame.rect, u, v) || !(pointAlpha(frame, u, v) >= hitThreshold)) return null
    const { x, y } = frame.localAt?.(u, v) ?? {
      x: (u - frame.rect.x) / frame.rect.width, y: (v - frame.rect.y) / frame.rect.height,
    }
    const areas = frame.regions.filter(region)
    const hotspot = !frame.placeholder ? frame.hotspotAt?.(u, v) : undefined
    const point = (zone: Zone, width = 1) => ({
      zone, hotspot, grip: { x: u, y: v }, x: clientX, y: clientY, width: bounds.width * frame.rect.width * width,
    })
    if (hotspot) return point(hotspot.base, hotspot.width)
    if (!areas.length) return point(y < 0.65 ? 'head' : 'body')
    const matches = areas.filter(r =>
      x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
    const match = matches.find(r => r.id === 'head') ?? matches[0]
    // In peek mode the exposed shoulder and hand are also grips, even
    // when the author only supplied a head hotspot.
    return match ? point(match.id, match.width) : peek ? point('body') : null
  } catch {
    return null
  }
}

export interface MemberHit {
  petId: string
  member: number
  revision: number
  zone: Zone
  hotspot?: Hotspot
  grip: { x: number; y: number }
}

export function memberHit(canvas: HTMLCanvasElement, clientX: number, clientY: number,
  petId: string, member: number, revision: number): MemberHit | null {
  const point = touchPoint(canvas, clientX, clientY)
  return point && { petId, member, revision, zone: point.zone, hotspot: point.hotspot, grip: point.grip }
}

export function sameHit(a?: MemberHit | null, b?: MemberHit | null) {
  return !!a && !!b && a.petId === b.petId && a.revision === b.revision &&
    a.member === b.member && a.zone === b.zone && a.hotspot?.id === b.hotspot?.id &&
    a.hotspot?.action === b.hotspot?.action
}
