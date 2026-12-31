import { interactionFor } from '../appearance/interactions'
import { presets, type Physics } from '../social/physics'
import { suspension } from '../pet/lift'

export type Point = { x: number; y: number; tilt?: number; phase?: 'lift' | 'swing' | 'shake' | 'long' | 'release' | 'airborne' | 'falling' | 'collision' | 'land-hard' | 'land-soft' }
export const stepMs = 10
const impactSteps = Math.ceil(interactionFor('collision')!.durationMs / stepMs)

// Local rehearsal against a fixed 1100 × 600 stage. It has no reference to a
// desktop host, absolute coordinates, utterance scheduler or gesture channel.
export function rehearse(preset: Physics, speed: number, height: number) {
  const { gravity, bounce } = presets[preset]
  const frames: Point[] = [{ x: 0, y: height }]
  let x = 0, y = height, vx = speed, vy = -Math.abs(speed) * .4
  let hits = 0, peak = 0, struck = 0
  for (let i = 1; i <= 400; i++) {
    let hit = false
    x += vx * .01
    if (Math.abs(x) > 550) {
      x = Math.sign(x) * 550
      vx *= hits < 3 ? -.32 : 0
      hit = true
    }
    vy += gravity * .01
    if (preset === 'glide' && vy > 400) {
      vy = 400
      vx *= .986
    }
    y -= vy * .01
    if (y > 600) {
      y = 600
      vy *= -.16
      hit = true
    }
    if (y <= 0) {
      y = 0
      peak = Math.max(peak, vy)
      if (vy * bounce <= 140 || hits >= 3) {
        frames.push({ x, y, phase: peak > 1000 ? 'land-hard' : 'land-soft' })
        break
      }
      hit = true
      vy *= -bounce
      vx *= preset === 'spring' ? .68 : .52
    }
    if (hit && hits < 4) {
      hits++
      struck = i + impactSteps
    }
    frames.push({ x, y, phase: i < struck ? 'collision' : vy >= 0 ? 'falling' : 'airborne' })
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
