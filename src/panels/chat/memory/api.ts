import { invoke } from '@tauri-apps/api/core'
import type { PetId } from '../../../preview/model'
import type { ChatTarget } from '../api'

export interface Persona {
  address: string
  relationship: string
  personality: string
  style: string
  boundaries: string
  instructions: string
  examples: string
}

export interface Fact {
  id: string
  topic: string
  text: string
  tags: string[]
  source: 'manual' | 'user'
  pinned: boolean
  updatedAt: number
  expiresAt: number | null
}

export interface PrivateProfile {
  petId: PetId
  sessionOnly: boolean
  revision: number
  personaRevision: number
  memoryRevision: number
  spaceId: string
  enabled: boolean
  persona: Persona
  facts: Fact[]
}

export type Edit =
  | { type: 'fresh' | 'persona'; persona: Persona }
  | { type: 'newSpace' | 'clear' }
  | { type: 'enabled'; enabled: boolean }
  | ({ type: 'put'; enable?: boolean; id?: string; expiresAt?: number | null } & Omit<Fact, 'id' | 'updatedAt' | 'expiresAt'>)
  | { type: 'delete'; id: string }

export function load(petId: PetId, sessionOnly = false) {
  return invoke<PrivateProfile>('private_profile', { petId, sessionOnly })
}

export function templateTarget(petId: PetId, sessionOnly = false) {
  return invoke<PrivateProfile>('private_profile', { petId, sessionOnly, personaOnly: true })
}

export function save({ petId, sessionOnly, revision, spaceId }: PrivateProfile, edit: Edit, personaOnly?: boolean) {
  return invoke<PrivateProfile>('edit_private', { petId, sessionOnly, revision, spaceId, edit, personaOnly })
}

export interface Preview {
  previewId: string
  enabled: boolean
  facts: Fact[]
  personaRevision: number
  memoryRevision: number
}

export function preview(target: ChatTarget, text: string) {
  return invoke<Preview>('preview_chat', { target, text })
}
