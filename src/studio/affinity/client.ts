import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { PetId } from '../../preview/model'

export interface Policy {
  enabled: boolean
  cooldownSeconds: number
  cap: number
  dailyCap: number
  decayDays: number
}

export interface View {
  revision: number
  policy: Policy
  score: number
  earnedToday: number
  cooldownRemaining: number
}

export function read(petId: PetId) {
  return invoke<View>('read_touch_affinity', { petId })
}

export function configure(petId: PetId, revision: number, policy: Policy) {
  return invoke<View>('configure_touch_affinity', { petId, revision, policy })
}

export function clear(petId: PetId, revision: number) {
  return invoke<View>('clear_touch_affinity', { petId, revision })
}

export function watch(petId: PetId, refresh: () => void) {
  return listen<string>('touch-affinity-changed', event => {
    if (event.payload === petId) refresh()
  })
}
