import type { ChatStatus, ConnectionTest, SaveChat } from '../panels/chat/settings/model'
import { defaultBinding, defaultChat, type ChatBinding, type ChatConfig } from '../panels/chat/binding'
import type { Dialogue, Grant, Studio, StudioEdit } from '../studio/model'
import type { Preferences, TtsConfig, Change } from '../voice/tts'
import { pets, type PetId } from '../preview/model'

// Copies have no pet id, credentials or session of their own. Slot zero
// always refers to the original. The snapshot stores only the extra scales.
export interface Group {
  mode: 'sync' | 'free'
  copies: number[]
}

export type GroupEdit =
  | { type: 'compose'; count: number; mode: Group['mode'] }
  | { type: 'scale'; target: number | 'group' | 'all'; percent: number }

export interface Visual {
  group?: Group
  id: PetId
  name: string
  appearance: PetId
  packId: string | null
  scale: number
  app: PetId
  runtime?: PetId
  shortcuts?: string[]
  revision: number
}

export interface Profile extends Visual {
  chat?: ChatBinding
  dialogue?: Dialogue
  grant?: Grant
  tts?: Preferences
  previousLook: Pick<Visual, 'appearance' | 'packId'> | null
  dshEnabled?: boolean
  dshBalance?: boolean
  voice: string
  alerts: boolean
  mode: 'manual' | 'follow' | 'resident'
  runtime: PetId
  accountRef: string | null
  generation: number
  position: { monitor: string; x: number; y: number } | null
}

export interface Snapshot {
  chat?: ChatConfig
  studio?: Studio
  tts?: TtsConfig
  schemaVersion: number
  pets: Profile[]
  groups?: Partial<Record<PetId, Group>>
  status: 'ready' | 'damaged' | 'future' | 'unavailable'
  hasBackup: boolean
}

export type Patch = Partial<Pick<Profile,
  'tts' | 'dshEnabled' | 'dshBalance' | 'name' | 'appearance' | 'packId' | 'scale' | 'app' | 'runtime' | 'voice' | 'alerts' | 'mode' | 'shortcuts'>>
export type Recovery = 'defaults' | 'backup'

export interface ProfileApi {
  saveChat?: SaveChat
  chatStatus?(): Promise<ChatStatus>
  testChat?(revision: number, test: ConnectionTest): Promise<void>
  editStudio?(revision: number, edit: StudioEdit): Promise<Snapshot>
  saveTts?(config: TtsConfig, change?: Change): Promise<Snapshot>
  list(): Promise<Snapshot>
  visual(): Promise<Visual>
  update(petId: PetId, revision: number, patch: Patch): Promise<Snapshot>
  updateGroup?(petId: PetId, revision: number, edit: GroupEdit): Promise<Snapshot>
  recover(source: Recovery): Promise<Snapshot>
  watch(notify: () => void): Promise<() => void>
}

export const appNames: Record<PetId, string> = { codex: 'Codex', antigravity: 'Antigravity', dsh: 'DSH' }

export function defaults(): Snapshot {
  return {
    schemaVersion: 6, status: 'ready', hasBackup: false, chat: defaultChat(),
    pets: pets.map(({ id, name }) => ({
      id, name, appearance: id, packId: null, previousLook: null, scale: 1, app: id, runtime: id,
      mode: 'manual', voice: '', alerts: true, position: null, accountRef: null,
      generation: 1, revision: 0, chat: defaultBinding(),
    })),
  }
}
