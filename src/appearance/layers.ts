import { semanticId, type Hotspot } from './hotspots'
import type { LiftInput } from './pack'

type Point = { x: number; y: number }
type Phase = LiftInput['phase']
interface Part<T> {
  id: string
  parent?: string
  asset: T
  visible: boolean
  z: number
  pivot: Point
  joint: Point
  limit: number
  grips?: string[]
  expressions?: Partial<Record<Phase, T>>
}
export interface Rig<T = number> {
  version: 1
  width: number
  height: number
  actions: Phase[]
  fallback: 'core:idle'
  rootGrip: Point
  foot: Point
  parts: Part<T>[]
}

function object(value: unknown, keys?: readonly string[]) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (!keys || Object.keys(value).every(key => keys.includes(key)))
}
function point(value: Point) {
  return object(value, ['x', 'y']) && [value.x, value.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)
}
const id = (value: unknown) => typeof value === 'string' && semanticId.test(value)
const phases = ['lift', 'swing', 'shake', 'long', 'release']

// The native plan has already resolved names and verified grip and still
// references. Author previews can pass the declared keys and grips instead.
export function validLayers(value: unknown): value is Rig
export function validLayers(value: unknown, author: { stills: ReadonlyMap<string, number>; hotspots: readonly Hotspot[] }): value is Rig<string>
export function validLayers(value: unknown, author?: { stills: ReadonlyMap<string, number>; hotspots: readonly Hotspot[] }) {
  const rig = value as Rig<number | string>
  if (!object(rig, ['version', 'width', 'height', 'actions', 'fallback', 'rootGrip', 'foot', 'parts']) ||
    rig.version !== 1 || rig.fallback !== 'core:idle' || !point(rig.rootGrip) || !point(rig.foot) ||
    ![rig.width, rig.height].every(n => Number.isInteger(n) && n >= 1 && n <= 2048) ||
    !Array.isArray(rig.actions) || !rig.actions.length || new Set(rig.actions).size !== rig.actions.length ||
    !rig.actions.every(a => phases.includes(a)) || !Array.isArray(rig.parts) || !rig.parts.length || rig.parts.length > 16) return false

  const assets = new Set<number>(), grips = new Set<string>()
  const parents = new Map<string, string | undefined>()
  let replacements = 0
  for (const p of rig.parts) {
    if (!object(p, ['id', 'parent', 'asset', 'visible', 'z', 'pivot', 'joint', 'limit', 'grips', 'expressions']) ||
      !id(p.id) || parents.has(p.id) || (p.parent !== undefined && !id(p.parent)) ||
      !point(p.pivot) || !point(p.joint) || typeof p.visible !== 'boolean' ||
      !Number.isInteger(p.z) || p.z < -32768 || p.z > 32767 ||
      !Number.isFinite(p.limit) || p.limit < 0 || p.limit > 60 ||
      (p.expressions !== undefined && !object(p.expressions, rig.actions)) ||
      (p.grips !== undefined && !Array.isArray(p.grips))) return false
    parents.set(p.id, p.parent)
    for (const key of p.grips ?? []) {
      if (!id(key) || grips.has(key) || (author && !author.hotspots.some(h => h.id === key && h.accepts.includes('grip')))) return false
      grips.add(key)
    }
    const variants = Object.values(p.expressions ?? {})
    replacements += variants.length
    for (const key of [p.asset, ...variants]) {
      const local = author ? typeof key === 'string' && id(key) && author.stills.get(key) : key
      if (typeof local !== 'number' || !Number.isInteger(local) || local < 0 || local > 255) return false
      assets.add(local)
    }
  }
  for (const part of rig.parts) {
    let name: string | undefined = part.id, depth = 0
    while (name !== undefined) {
      if (!parents.has(name) || ++depth > 6) return false
      name = parents.get(name)
    }
  }
  return assets.size <= 16 && replacements <= 24 && grips.size <= 64 && rig.parts.some(p => p.visible)
}

// Rigid transforms in the unit square of the final canvas. Keep the aspect
// ratio in the source rectangle, so rotation never stretches a bone.
export interface Transform { c: number; s: number; x: number; y: number }
const identity: Transform = { c: 1, s: 0, x: 0, y: 0 }
export function project(t: Transform, p: Point) {
  return { x: t.x + t.c * p.x - t.s * p.y, y: t.y + t.s * p.x + t.c * p.y }
}
export function inverse(t: Transform, p: Point) {
  return { x: (p.x - t.x) * t.c + (p.y - t.y) * t.s, y: (p.y - t.y) * t.c - (p.x - t.x) * t.s }
}
export function rotate(parent: Transform, origin: Point, joint: Point, degrees: number): Transform {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  const c = parent.c * cos - parent.s * sin, s = parent.s * cos + parent.c * sin
  const anchor = project(parent, joint)
  return { c, s, x: anchor.x - c * origin.x + s * origin.y, y: anchor.y - s * origin.x - c * origin.y }
}
export const tiltAround = (grip: Point, tilt: number) => rotate(identity, grip, grip, tilt)

export function poseLayers(rig: Rig, lift: LiftInput, angles: ReadonlyMap<string, number>, phase: Phase) {
  const width = Math.min(1, rig.width / rig.height), height = Math.min(1, rig.height / rig.width)
  const x = (1 - width) / 2, y = (1 - height) / 2
  const toCanvas = (p: Point) => ({ x: x + width * p.x, y: y + height * p.y })
  const fromCanvas = (p: Point) => ({ x: (p.x - x) / width, y: (p.y - y) / height })
  const joints = new Map<string, { current: Transform; rest: Transform }>()
  const parts = new Map(rig.parts.map(p => [p.id, p]))
  function solve(p: Rig['parts'][number]): { current: Transform; rest: Transform } {
    const known = joints.get(p.id)
    if (known) return known
    const parent = p.parent && parts.get(p.parent)
    const base = parent ? solve(parent) : { current: identity, rest: identity }
    const pivot = toCanvas(p.pivot), joint = toCanvas(p.joint)
    const pair = { current: rotate(base.current, pivot, joint, angles.get(p.id) ?? 0),
      rest: rotate(base.rest, pivot, joint, 0) }
    joints.set(p.id, pair)
    return pair
  }
  const ordered = rig.parts.filter(p => p.visible).sort((a, b) => a.z - b.z)
  const target = ordered.find(p => lift.hotspot && p.grips?.includes(lift.hotspot))
  const root = rig.parts.find(p => !p.parent)!
  const held = solve(target ?? root)
  const grip = point(lift.grip) ? lift.grip : toCanvas(rig.rootGrip)
  const moved = project(held.current, inverse(held.rest, grip))
  const layers = ordered.map(part => {
    const { rest, current } = solve(part)
    const t = { ...current, x: current.x + grip.x - moved.x, y: current.y + grip.y - moved.y }
    return { part, asset: part.expressions?.[phase] ?? part.asset, t, rest }
  })
  return { layers, target, rect: { x, y, width, height }, fromCanvas, toCanvas }
}

export interface JointState { angle: number; velocity: number }
// Exact underdamped spring solution for a piecewise constant target.
// Long scheduling gaps release stale velocity instead of catching up.
export function swing(previous: JointState, target: number, limit: number, seconds: number): JointState {
  const goal = Math.max(-limit, Math.min(limit, target))
  if (seconds > .12 || seconds < 0) return { angle: goal, velocity: 0 }
  const damping = 9, frequency = 13, decay = Math.exp(-damping * seconds)
  const sin = Math.sin(frequency * seconds), cos = Math.cos(frequency * seconds)
  const offset = previous.angle - goal, amplitude = (previous.velocity + damping * offset) / frequency
  const delta = decay * (offset * cos + amplitude * sin)
  const velocity = decay * frequency * (amplitude * cos - offset * sin) - damping * delta
  const angle = goal + delta
  if (Math.abs(angle) > limit) return { angle: Math.sign(angle) * limit, velocity: 0 }
  if (Math.abs(delta) < .01 && Math.abs(velocity) < .1) return { angle: goal, velocity: 0 }
  return { angle, velocity }
}
