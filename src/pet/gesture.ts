import type { RenderFrame } from '../appearance/frame'
import type { Region } from '../appearance/pack'
import { belowShoulder, peekMask } from './peekGeometry'
import { getFrame, hitThreshold } from '../appearance/frame'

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

export function zoneAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): Zone | null {
  return touchPoint(canvas, clientX, clientY)?.zone ?? null
}

export function touchPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
  const bounds = canvas.getBoundingClientRect()
  if (!bounds.width || !bounds.height || !canvas.width || !canvas.height) return null
  const u = (clientX - bounds.left) / bounds.width
  const v = (clientY - bounds.top) / bounds.height
  try {
    const frame = getFrame(canvas)
    const peek = peekMask(canvas)
    if (peek?.clip && belowShoulder(peek.clip, u, v)) return null
    // The native mask is sampled less frequently than animation frames.
    // Recheck the actual point before committing to a gesture.
    if (!frame || !inside(frame.rect, u, v) || !(frame.alphaAt(u, v) >= hitThreshold)) return null
    const x = (u - frame.rect.x) / frame.rect.width
    const y = (v - frame.rect.y) / frame.rect.height
    const areas = frame.regions.filter(region)
    const point = (zone: Zone, width = 1) => ({
      zone, x: clientX, y: clientY, width: bounds.width * frame.rect.width * width,
    })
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
