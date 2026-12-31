import type { Cut } from './atomic'
import type { ModelSource } from './model3d'
import { invoke } from '@tauri-apps/api/core'

import type { Rig } from './layers'
export { validLayers, type Rig } from './layers'
import type { Hotspot } from './hotspots'
export { hotspotAt, validHotspots, type Hotspot } from './hotspots'

export interface LiftInput {
  round: number
  phase: 'lift' | 'swing' | 'shake' | 'long' | 'release'
  grip: { x: number; y: number }
  hotspot?: string
  pressed?: Hotspot
  tilt: number
}

export interface Region {
  id: 'head' | 'body'
  x: number
  y: number
  width: number
  height: number
}

export interface Candidate {
  /** Distinguishes multiple cuts of one asset within a resolved action. */
  variant?: number
  weight?: number
  cut?: Cut
  assetId: number
  kind: 'still' | 'strip' | 'video'
  frameCount: number
  fps: number
  perStrip: number
  hasAudio: boolean
  hasPoster: boolean
}

export interface Plan extends ModelSource {
  requestedAction?: string
  catalogRevision?: number
  reason?: string
  resolvedAction: string
  regions: Region[]
  hotspots?: Hotspot[]
  layers?: Rig
  posterAvailable: boolean
  idleStillId: number | null
  candidates: Candidate[]
}

export interface ActionSource { petId?: string; sourceId?: string; localPose?: string }

export function resolveAction(packId: string, action: string, source?: ActionSource) {
  const { petId, sourceId, localPose } = source ?? {}
  return invoke<Plan>('resolve_pack_action', { packId, action, petId, sourceId, localPose })
}

// Keep this history local to a single renderer. Two pets wearing the same
// pack must not affect each other's choices. Aliases share the resolved slot.
export function selectAsset(plan: Plan, history: Map<string, number>, mode = '2d', random = Math.random) {
  const key = mode + '/' + plan.resolvedAction
  const previous = history.get(key)
  const pool = plan.candidates.length > 1
    ? plan.candidates.filter(item => (item.variant ?? item.assetId) !== previous)
    : plan.candidates
  const total = pool.reduce((sum, item) => sum + (item.weight ?? 1), 0)
  let target = pool.length === 1 ? 0 : random() * total
  for (const item of pool) {
    target -= item.weight ?? 1
    if (target < 0) {
      history.set(key, item.variant ?? item.assetId)
      return item
    }
  }
  throw new Error('没有可用的动作素材')
}

// The native normalizer returns only approved PNG data. No path or URL from
// an imported manifest reaches a browser decoder.
export async function decode(payload: string) {
  const raw = atob(payload)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}
