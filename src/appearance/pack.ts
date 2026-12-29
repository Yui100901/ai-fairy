import type { ModelSource } from './model3d'
import { invoke } from '@tauri-apps/api/core'

export interface Region {
  id: 'head' | 'body'
  x: number
  y: number
  width: number
  height: number
}

export interface Candidate {
  assetId: number
  kind: 'still' | 'strip' | 'video'
  frameCount: number
  fps: number
  perStrip: number
  hasAudio: boolean
  hasPoster: boolean
}

export interface Plan extends ModelSource {
  resolvedAction: string
  regions: Region[]
  posterAvailable: boolean
  idleStillId: number | null
  candidates: Candidate[]
}

export function resolveAction(packId: string, action: string) {
  return invoke<Plan>('resolve_pack_action', { packId, action })
}

// Keep this history local to a single renderer. Two pets wearing the same
// pack must not affect each other's choices. Aliases share the resolved slot.
export function selectAsset(plan: Plan, history: Map<string, number>) {
  const previous = history.get(plan.resolvedAction)
  const pool = plan.candidates.length > 1
    ? plan.candidates.filter(item => item.assetId !== previous)
    : plan.candidates
  const item = pool.length === 1 ? pool[0] : pool[Math.floor(Math.random() * pool.length)]
  if (!item) throw new Error('没有可用的动作素材')
  history.set(plan.resolvedAction, item.assetId)
  return item
}

// The native normalizer returns only approved PNG data. No path or URL from
// an imported manifest reaches a browser decoder.
export async function decode(payload: string) {
  const raw = atob(payload)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}
