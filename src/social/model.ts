import type { Visual } from '../profiles/model'
import type { RenderFrame } from '../appearance/frame'

export type Mode = 'off' | 'quiet' | 'daily' | 'lively'
export interface Preferences {
  touchMood?: boolean; liftMotion?: boolean; propInvites?: boolean
  goodnight?: boolean; sleepNest?: boolean; pinQuota?: boolean
  perch?: boolean; followEdge?: boolean; walkEdge?: boolean; leap?: boolean; climb?: boolean
  catch?: boolean; returnThrow?: boolean; rescue?: boolean
  gravity?: boolean; physics?: import('./physics').Physics; sideImpact?: import('./physics').SideImpact
  paused: boolean; fixed: boolean; initiate: boolean; respond: boolean
  temperament: 'calm' | 'playful' | 'shy' | 'brave'
  move: boolean; wander: boolean; contact: boolean; lift: boolean; threat: boolean
  affection: boolean; caress: boolean; gaze: boolean; flee: boolean; typing: boolean; desktopRhythm: boolean; escape: boolean
}
export interface Ability {
  look: string; flies: boolean; mass: number; capacity: number
  x: number; y: number; mirror: boolean; node: string
}
export interface Config {
  revision: number; mode: Mode; memory: boolean; reduced: boolean; pauseUntil: number
  experimental: boolean; exclusions: number[][]
  pets: Record<string, Preferences>; abilities: Record<string, Ability>
}
export interface Attitude {
  version: 1
  affection?: number
  trust?: number
  fear?: number
  dependence?: number
  rivalry?: number
  resentment?: number
  updatedAt: number
  lastEvent: string
  halfLifeMs?: number
  experiences?: import('../psychology/engine/model').Recent[]
}
export interface Pair {
  aToB?: Attitude
  bToA?: Attitude
  a: string; b: string; paused: boolean; score: number; recent: string[]
  cards?: { event: string; day: number; reversed: boolean }[]
}
export interface FrameTimings {
  paired: number
  unpaired: number
  p50: number | null
  p95: number | null
  max: number | null
  last: { planned: number; frames: [number, number]; skew: number } | null
}
export interface Settings { timings?: FrameTimings; desktopRhythm?: boolean; config: Config; pairs: Pair[]; storage: boolean }
export const standard: Preferences = {
  sideImpact: 'bounce',
  touchMood: false, liftMotion: false, propInvites: false,
  goodnight: false, sleepNest: false, pinQuota: false,
  paused: false, fixed: false, initiate: true, respond: true, temperament: 'calm',
  move: false, wander: false, contact: false, lift: false, threat: false,
  affection: false, caress: false, gaze: false, flee: false, typing: false, desktopRhythm: false, escape: false,
}
export const abilityFor = (pet: Visual): Ability => ({
  look: pet.packId ?? pet.appearance, flies: false, mass: 0, capacity: 0, x: .5, y: .1, mirror: false, node: '',
})
export function currentAbility(config: Config, pet: Visual) {
  const value = config.abilities[pet.id]
  const initial = abilityFor(pet)
  return value?.look === initial.look ? value : initial
}

export function contactPoint(frame: RenderFrame, ability: Ability) {
  const { node, x, y, mirror } = ability
  if (frame.project || node) return node ? frame.project?.(node) : undefined
  const r = frame.rect
  if (!(r.width > 0 && r.height > 0 && x >= 0 && x <= 1 && y >= 0 && y <= 1)) return
  return { x: r.x + (mirror ? 1 - x : x) * r.width, y: r.y + y * r.height }
}

export function bodyBox(frame: RenderFrame, size: number, left: number, top: number) {
  const r = frame.rect
  const body = frame.regions.find(region => region.id === 'body')
  // Legacy sprites use a stable central torso, never the bubble or the whole window.
  const b = body ?? { x: .18, y: .15, width: .64, height: .76 }
  return [left + size * (r.x + r.width * b.x), top + size * (r.y + r.height * b.y),
    size * r.width * b.width, size * r.height * b.height]
}
