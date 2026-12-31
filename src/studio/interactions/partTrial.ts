import { invoke } from '@tauri-apps/api/core'
import { semanticId } from '../../appearance/hotspots'
import type { PartDesign, PartGesture } from '../../appearance/partBindings'
import type { Profile } from '../../profiles/model'

export interface PartTrial {
  partId: string
  ruleId?: string
  source: 'owner' | 'author' | 'fallback'
  reason?: string
  action?: string
  line?: string
  emotion?: string
  matchedPart?: string
}

// A null draft previews the author version, even when the owner previously
// saved overrides. The native selector derives the part from the hit zone.
export async function previewPartReply(pet: Profile, design: PartDesign | null, zoneId: string,
  gesture: PartGesture): Promise<PartTrial> {
  if (!pet.enabled || !pet.packId || (design && design.packId !== pet.packId) || !semanticId.test(zoneId))
    throw new Error('试触区域或形象已变化，请重新选择')
  const request = { petId: pet.id, packId: pet.packId, visualRevision: pet.revision, design, zoneId, gesture }
  return invoke<PartTrial>('preview_part_reply', { request })
}
