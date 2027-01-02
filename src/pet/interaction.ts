import { invoke } from '@tauri-apps/api/core'
import type { ReleaseGrant, Vector } from './gravity'

type Release = { schema: 1; velocity: Vector; revision: number }

export function setInteraction(active: boolean, choice?: boolean, release?: Release, focus?: boolean) {
  return invoke<ReleaseGrant | null>('set_pet_interaction', { active, choice, release, focus })
}
