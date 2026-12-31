import type { Region } from './pack'

export interface Hotspot extends Omit<Region, 'id'> {
  id: string
  action: string
  base: Region['id']
  priority: number
  shape: 'rect' | 'ellipse'
  accepts: ('touch' | 'prop' | 'grip')[]
  firstFrame?: number
  lastFrame?: number
}

const fields = new Set(['id', 'action', 'base', 'priority', 'shape', 'accepts', 'x', 'y', 'width', 'height', 'firstFrame', 'lastFrame'])
export const semanticId = /^[A-Za-z0-9_-]{1,64}$/
const actionId = /^[a-z][a-z0-9_-]{0,31}:[a-z][a-z0-9_-]{0,31}$/

// A range describes the intersection of all eligible cuts of this action.
// The same coordinates must be safe for any candidate the player may select.
export function validHotspots(value: unknown,
  range?: (action: string) => { first: number; last: number } | undefined,
): value is Hotspot[] {
  if (!Array.isArray(value) || value.length > 64) return false
  const ids = new Set<string>()
  return value.every((spot: Hotspot) => {
    if (!spot || typeof spot !== 'object' || Object.keys(spot).some(key => !fields.has(key)) ||
      typeof spot.id !== 'string' || !semanticId.test(spot.id) || ids.has(spot.id) ||
      typeof spot.action !== 'string' || !actionId.test(spot.action) ||
      !['head', 'body'].includes(spot.base) || !['rect', 'ellipse'].includes(spot.shape) ||
      !Number.isInteger(spot.priority) || spot.priority < 0 || spot.priority > 255 ||
      !Array.isArray(spot.accepts) || !spot.accepts.length || spot.accepts.length > 3 ||
      spot.accepts.some(kind => !['touch', 'prop', 'grip'].includes(kind)) ||
      new Set(spot.accepts).size !== spot.accepts.length) return false
    const { x, y, width, height, firstFrame, lastFrame } = spot
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x + width > 1 || y + height > 1) return false
    ids.add(spot.id)
    const bounds = range ? range(spot.action) : { first: 0, last: 4095 }
    return !!bounds && ((firstFrame === undefined && lastFrame === undefined) ||
      (firstFrame !== undefined && lastFrame !== undefined && Number.isInteger(firstFrame) && Number.isInteger(lastFrame)
        && firstFrame >= bounds.first && firstFrame <= lastFrame && lastFrame <= bounds.last))
  })
}

export function hotspotAt(zones: readonly Hotspot[], x: number, y: number, action: string, frame: number) {
  let chosen: Hotspot | undefined
  for (const zone of zones) {
    if (zone.action !== action || (chosen && zone.priority <= chosen.priority) ||
      (zone.firstFrame !== undefined && (frame < zone.firstFrame || frame > zone.lastFrame!))) continue
    const u = (x - zone.x) / zone.width, v = (y - zone.y) / zone.height
    if (u >= 0 && u < 1 && v >= 0 && v < 1 &&
      (zone.shape === 'rect' || (u - .5) ** 2 + (v - .5) ** 2 <= .25)) chosen = zone
  }
  return chosen
}
