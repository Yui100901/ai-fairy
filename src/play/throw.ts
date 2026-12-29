// Virtual playfield. All hit tests and forces use this space, independent
// of CSS scaling and device pixel ratio. Distances in units, time in seconds.
export type Point = { x: number; y: number }
export const field = { width: 600, height: 260 }
export const rest = { x: 150, y: 184 }
export const catcher = 480
export const maxPull = 104
const radius = 22
const gravity = 620

export function localPoint(bounds: DOMRect, x: number, y: number): Point | undefined {
  if (bounds.width <= 0 || bounds.height <= 0) return
  return { x: (x - bounds.left) * field.width / bounds.width, y: (y - bounds.top) * field.height / bounds.height }
}

export function pull(from: Point, to: Point) {
  const x = to.x - from.x
  const y = to.y - from.y
  const length = Math.hypot(x, y)
  const scale = maxPull / Math.max(length, maxPull)
  return { x: x * scale, y: y * scale }
}

export interface Flight {
  origin: Point
  velocity: Point
  seconds: number
  caught: boolean
}

export function launch(origin: Point, draw: Point): Flight | undefined {
  const force = pull({ x: 0, y: 0 }, draw)
  if (Math.hypot(force.x, force.y) < 6) return
  // A horizontal pull gives a gentle lob. Limit the peak so a high
  // interception never sends the paper out through the top of the field.
  const up = Math.sqrt(2 * gravity * Math.max(0, origin.y - radius))
  const vy = Math.max(-up, -262 - 3.4 * force.y)
  const vx = -5 * force.x
  const floor = (Math.sqrt(vy * vy + 2 * gravity * Math.max(0, rest.y - origin.y)) - vy) / gravity
  const side = vx === 0 ? Infinity : ((vx > 0 ? field.width - radius : radius) - origin.x) / vx
  const seconds = Math.max(0, Math.min(floor, side))
  const caught = floor <= side && Math.abs(origin.x + vx * floor - catcher) <= 58
  return { origin, velocity: { x: vx, y: vy }, seconds, caught }
}

export function pointAt({ origin, velocity, seconds }: Flight, elapsed: number): Point {
  const t = Math.max(0, Math.min(elapsed, seconds))
  return { x: origin.x + velocity.x * t, y: origin.y + velocity.y * t + .5 * gravity * t * t }
}
