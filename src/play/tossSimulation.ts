import { interactionFor } from '../appearance/interactions'
import { presets, rebound, type Physics, type SideImpact, type WallHit } from '../social/physics'
import { suspension } from '../pet/lift'

export type Point = { x: number; y: number; tilt?: number; wall?: WallHit; edge?: 'peek' | 'stop'; phase?: 'lift' | 'swing' | 'shake' | 'long' | 'release' | 'airborne' | 'falling' | 'collision' | 'land-hard' | 'land-soft' }
export const stepMs = 10
const impactSteps = Math.ceil(interactionFor('collision')!.durationMs / stepMs)

function crossing(start: number, delta: number, low: number, high: number) {
  if (delta > 0 && start + delta >= high) return Math.min(1, Math.max(0, (high - start) / delta))
  if (delta < 0 && start + delta <= low) return Math.min(1, Math.max(0, (low - start) / delta))
  return Infinity
}

// Local rehearsal against a fixed 1100 × 600 stage. Mirror the native
// logical sweep without access to desktop windows, gestures or preferences.
export function rehearse(preset: Physics, speed: number, height: number, side: SideImpact = 'bounce') {
  const { gravity, bounce } = presets[preset]
  const frames: Point[] = [{ x: 0, y: height }]
  const initialY = -Math.abs(speed) * .4
  const factor = Math.max(1, Math.hypot(speed, initialY) / 1800)
  let x = 0, y = 0, vx = speed / factor, vy = Math.max(-1100, initialY / factor)
  const top = height - 600
  let hits = 0, peak = 0, struck = 0
  for (let i = 1; i <= 400; i++) {
    let hit = false
    let wall: WallHit | undefined
    const incoming = vx
    const dx = vx * .01
    vy += gravity * .01
    if (preset === 'glide' && vy > 400) {
      vy = 400
      vx *= .986
    }
    const dy = vy * .01
    const tx = crossing(x, dx, -550, 550)
    const ty = crossing(y, dy, top, height)
    const t = Math.min(1, tx, ty)
    x = Math.max(-550, Math.min(550, x + dx * t))
    const fromY = y
    y = Math.max(top, Math.min(height, y + dy * t))
    if (tx === t) {
      x = incoming > 0 ? 550 : -550
      vx = side === 'bounce' ? rebound(incoming, hits) : 0
      wall = { atMs: i * stepMs, right: incoming > 0, incoming, outgoing: vx }
      if (side !== 'bounce') {
        frames.push({ x, y: height - y, wall, edge: side })
        break
      }
      if (!Number.isFinite(ty)) y = fromY + dy
      hit = true
    }
    if (ty === t) {
      if (dy < 0) {
        y = top
        vy *= -.16
      } else {
        y = height
        peak = Math.max(peak, vy)
        if (vy * bounce <= 140 || hits >= 3) {
          frames.push({ x, y: 0, wall, phase: peak > 1000 ? 'land-hard' : 'land-soft' })
          break
        }
        vy *= -bounce
        vx *= preset === 'spring' ? .68 : .52
      }
      hit = true
    }
    if (hit && hits < 4) {
      hits++
      struck = i + impactSteps
    }
    frames.push({ x, y: height - y, wall, phase: i < struck ? 'collision' : vy >= 0 ? 'falling' : 'airborne' })
  }
  return frames
}

export function rehearseLift(height: number) {
  const sample = suspension(0)
  const frames: Point[] = []
  for (let ms = 0; ms < 3300; ms += stepMs) {
    const dx = ms === 380 || ms === 540 ? 34 : ms === 460 ? -36 : 0
    frames.push({ x: 0, y: height, ...sample(ms, dx) })
  }
  return frames.concat(Array.from({ length: 20 }, () => ({ x: 0, y: height, phase: 'release' as const })))
}
