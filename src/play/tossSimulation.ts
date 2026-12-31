import { invoke, isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useState } from 'react'
import type { Physics, SideImpact, WallHit } from '../social/physics'
import { suspension } from '../pet/lift'

export type Phase = 'airborne' | 'falling' | 'collision' | 'land-hard' | 'land-soft'
export type Point = {
  x: number; y: number; tilt?: number; wall?: WallHit; edge?: 'peek' | 'stop'
  phase?: 'lift' | 'swing' | 'shake' | 'long' | 'release' | Phase
}
export const stepMs = 10
export type TossInput = { preset: Physics; speed: number; height: number; side: SideImpact }
export type Preview = {
  schema: 1; requestId: number; ms: number; spin: number
  points: [ms: number, x: number, height: number][]
  stages: [ms: number, phase: Phase | 'peek' | 'stop'][]
  walls: WallHit[]
  reference: { outgoing: number; ms: number; x: number } | null
}

let serial = 0
export const unavailable = '当前环境没有同源物理计算模块，无法试抛。请在桌面版小屋中使用。'
export function canRehearse() {
  return isTauri()
}

export async function rehearse({ preset, speed, height, side }: TossInput) {
  if (!canRehearse()) throw Error(unavailable)
  const requestId = ++serial
  const plan = await invoke<Preview>('rehearse_toss', { request: { schema: 1, requestId, preset, speed, height, side } })
  if (plan.schema !== 1 || plan.requestId !== requestId || !Number.isInteger(plan.ms) || plan.ms < 1 || plan.ms > 4000 ||
    plan.points.length > 120 || plan.stages.length > 24 || plan.walls.length > 4 ||
    plan.points[0]?.[0] !== 0 || plan.points.at(-1)?.[0] !== plan.ms ||
    plan.stages[0]?.[0] !== 0 || plan.stages.at(-1)?.[0] !== plan.ms) throw Error('试抛回执已失效')
  return plan
}

type Result = { input: TossInput; plan?: Preview; error?: string }

// An input object identifies one deliberate run, even when the chosen fields
// repeat. Changing script, hiding the editor or unmounting retires its reply.
export function useTossPlan(input?: TossInput) {
  const [result, set] = useState<Result>()
  useLayoutEffect(() => {
    if (!input) return
    let current = true
    void rehearse(input).then(plan => {
      if (current) set({ input, plan })
    }, () => {
      if (current) set({ input, error: canRehearse() ? '试抛暂不可用，请重新开始。' : unavailable })
    })
    return () => { current = false }
  }, [input])
  return input && result?.input === input ? result : undefined
}

// Only interpolate screen positions. The host chooses every phase, contact,
// spin, final pose and reference result, including the exact terminal time.
export function interpolate(plan: Preview) {
  const frames: Point[] = []
  let k = 0, stage = 0
  for (let ms = 0; ms <= plan.ms; ms += stepMs) {
    while (plan.points[k + 1] && plan.points[k + 1]![0] <= ms) k++
    while (plan.stages[stage + 1] && plan.stages[stage + 1]![0] <= ms) stage++
    const [at, x, y] = plan.points[k]!
    const next = plan.points[k + 1]
    const t = next ? (ms - at) / (next[0] - at) : 0
    const point: Point = {
      x: next ? x + (next[1] - x) * t : x,
      y: next ? y + (next[2] - y) * t : y,
      wall: plan.walls.find(hit => hit.atMs === ms),
    }
    const phase = plan.stages[stage]![1]
    if (phase === 'peek' || phase === 'stop') point.edge = phase
    else point.phase = phase
    frames.push(point)
  }
  return frames
}

// This local prefix animates a stationary grip. It has no bearing on the
// release velocity, stage or flight results.
export function rehearseLift(height: number) {
  const sample = suspension(0)
  const frames: Point[] = []
  for (let ms = 0; ms < 3300; ms += stepMs) {
    const dx = ms === 380 || ms === 540 ? 34 : ms === 460 ? -36 : 0
    frames.push({ x: 0, y: height, ...sample(ms, dx) })
  }
  return frames.concat(Array.from({ length: 20 }, () => ({ x: 0, y: height, phase: 'release' as const })))
}
