export type Zone = 'head' | 'body'
interface Region {
  id: Zone
  x: number
  y: number
  width: number
  height: number
}

function region(value: unknown): value is Region {
  if (!value || typeof value !== 'object') return false
  const r = value as Region
  return (r.id === 'head' || r.id === 'body') &&
    [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
    r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
    r.x + r.width <= 1 && r.y + r.height <= 1
}

function regions(source: string | undefined): Region[] {
  try {
    const result: unknown = source ? JSON.parse(source) : null
    return Array.isArray(result) ? result.filter(region) : []
  } catch {
    return []
  }
}

// Coordinates in the pack refer to the actual image, excluding the empty
// margins added when fitting a rectangular frame into the square canvas.
export function zoneAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): Zone | null {
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height || !canvas.width || !canvas.height) return null
  const u = (clientX - rect.left) / rect.width
  const v = (clientY - rect.top) / rect.height
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null

  const aspect = Number(canvas.dataset.aspect)
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const x = (u - 0.5) / Math.min(1, ratio) + 0.5
  const y = (v - 0.5) / Math.min(1, 1 / ratio) + 0.5
  if (x < 0 || x >= 1 || y < 0 || y >= 1) return null

  // The native mask may reflect an earlier animation frame. Read just one
  // pixel on click, in backing pixels, so transparent holes stay inert.
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx || ctx.getImageData(Math.floor(u * canvas.width),
      Math.floor(v * canvas.height), 1, 1).data[3]! < 24) return null
  } catch {
    return null
  }

  const areas = regions(canvas.dataset.regions)
  if (!areas.length) return y < 0.65 ? 'head' : 'body'
  const matches = areas.filter(r =>
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
  // When a broad body region overlaps the head, touching the head wins.
  if (matches.some(r => r.id === 'head')) return 'head'
  if (matches.length) return 'body'
  return null
}
