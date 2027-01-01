import type { ModelSettings } from '../appearance/model3d'
import type { PartGesture } from '../appearance/partBindings'
import type { SpatialZone } from '../appearance/spatial'
import type { ChatStatus, ConnectionTest, SaveChat } from '../panels/chat/settings/model'
import { defaultBinding, defaultChat, type ChatBinding, type ChatConfig } from '../panels/chat/binding'
import type { Dialogue, Grant, Studio, StudioEdit } from '../studio/model'
import type { Preferences, TtsConfig, Change } from '../voice/tts'
import type { Behavior } from '../wardrobe/Preview'
import { pets, type Builtin, type PetId, type Provider } from '../preview/model'

// Copies have no pet id, credentials or session of their own. Slot zero
// always refers to the original. The snapshot stores only the extra scales.
export interface Group {
  mode: 'sync' | 'free'
  copies: number[]
}

export type GroupScale = { target: number | 'group' | 'all'; percent: number }

export type GroupEdit =
  | { type: 'compose'; count: number; mode: Group['mode'] }
  | ({ type: 'scale' } & GroupScale)

// A read-only input index. The host resolves inherited rules, including
// explicit disables, without exposing the rule contents to the pet window.
export interface InteractionMap {
  // The renderer captures the authorized 2D hotspots in its current frame.
  hotspotRevision?: string
  zones?: Record<string, string>
  spatial?: SpatialZone[]
  gestures?: Record<string, PartGesture[]>
}

export interface Visual {
  interactionMap?: InteractionMap
  networkStrip?: 'off' | 'hover' | 'always'
  group?: Group
  displayId?: string
  id: PetId
  name: string
  appearance: Builtin
  packId: string | null
  modelSettings?: ModelSettings | null
  scale: number
  app: Provider
  runtime?: Provider
  shortcuts?: string[]
  revision: number
}

export interface Profile extends Visual {
  partDesigns?: Record<string, import('../appearance/partBindings').PartDesign>
  enabled: boolean
  aliases?: string[]
  behavior?: Behavior
  chat?: ChatBinding
  dialogue?: Dialogue
  grant?: Grant
  tts?: Preferences
  previousLook: Pick<Visual, 'appearance' | 'packId' | 'modelSettings'> | null
  dshEnabled?: boolean
  dshBalance?: boolean
  voice: string
  alerts: boolean
  mode: 'manual' | 'follow' | 'resident'
  runtime: Provider
  accountRef: string | null
  generation: number
  position: { monitor: string; x: number; y: number } | null
}

export interface Snapshot {
  rosterRevision: number
  legacyIsolated?: boolean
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
  'aliases' | 'behavior' | 'tts' | 'dshEnabled' | 'dshBalance' | 'name' | 'appearance' | 'packId' | 'modelSettings' | 'scale' | 'app' | 'runtime' | 'voice' | 'networkStrip' | 'alerts' | 'mode' | 'shortcuts'>> & {
    groupScale?: GroupScale
    forgetPartDesign?: string
    partDesign?: import('../appearance/partBindings').PartDesign | null
  }
export type Recovery = 'defaults' | 'backup'

export interface CreatePet {
  name: string
  appearance: Builtin
  packId?: string | null
  modelSettings?: ModelSettings
  workId?: string
  studioRevision?: number
}

export type RosterEdit =
  | ({ type: 'create' } & CreatePet)
  | { type: 'copy'; petId: PetId; name: string }
  | { type: 'enable'; petId: PetId; enabled: boolean }
  | { type: 'move'; petId: PetId; index: number }
  | { type: 'remove'; petId: PetId }

export interface ProfileApi {
  listRules?: typeof import('../appearance/catalog').listRules
  editRoster?(revision: number, edit: RosterEdit): Promise<Snapshot>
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

export const officialNames = { codex: 'Codex', antigravity: 'Antigravity', dsh: 'DSH' }
export const appNames: Record<Provider, string> = { ...officialNames, unbound: '未关联' }

export function shortId(id: PetId) { return id.startsWith('pet-') ? id.slice(-8) : id }
export function petLabel(pet: Pick<Profile, 'id' | 'name'>, pets: Pick<Profile, 'id' | 'name'>[]) {
  const same = pets.filter(other => other.id !== pet.id && other.name === pet.name)
  if (!same.length) return pet.name
  const suffix = shortId(pet.id)
  return pet.name + ' · ' + (same.some(other => shortId(other.id) === suffix) ? pet.id : suffix)
}

export function defaults(): Snapshot {
  return {
    schemaVersion: 7, rosterRevision: 0, status: 'ready', hasBackup: false, chat: defaultChat(),
    pets: pets.map(({ id, name }) => ({
      id, name, enabled: true, appearance: id, packId: null, previousLook: null, scale: 1, app: id, runtime: id,
      mode: 'manual', voice: '', alerts: true, position: null, accountRef: null,
      generation: 1, revision: 0, chat: defaultBinding(),
    })),
  }
}
