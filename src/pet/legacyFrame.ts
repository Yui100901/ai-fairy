import { canvasFrame, getFrame } from '../appearance/frame'
import type { Region } from '../appearance/pack'

// Migration bridge for the original Fairy/PackFairy canvases only. A managed
// target that publishes null is invalid; never sample its previous bitmap.
export function currentFrame(canvas: HTMLCanvasElement) {
  const frame = getFrame(canvas)
  if (frame !== undefined) return frame
  if (!canvas.matches('.touch > canvas, canvas[data-aspect][data-regions]')) return null
  const context = canvas.getContext('2d')
  if (!context) return null
  const ratio = Number(canvas.dataset.aspect)
  const aspect = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  let regions: Region[] = []
  try {
    const value: unknown = JSON.parse(canvas.dataset.regions ?? '[]')
    if (Array.isArray(value)) regions = value
  } catch { /* fall back to default zones */ }
  return canvasFrame(canvas, context, aspect, regions)
}
