import { watchWindowScale } from '../adapters/windowScale'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { SoloCatalog } from './actions'
import type { ModelInfo } from '../appearance/model3d'
import type { Persona } from '../wardrobe/Preview'
import { bindModel } from './model'
import type { Desktop } from '../desktop'
import type { Group, Profile } from '../profiles/model'
import { bindSoloChannels } from '../runtime/channel'
import { readSolo, type SoloManifest } from './manifest'
import type { Surface } from './links'

export interface Info {
  manifest: SoloManifest
  services?: boolean
  links?: Surface
  content?: {
    catalog?: SoloCatalog | null
    persona?: Persona | null; autoLines?: number
    packId?: string | null; model?: ModelInfo; hasFlat: boolean; view?: unknown
    libraryId?: string | null
  }
  hostVersion: string
  key: string
  preferences: { scale: number; muted: boolean; topmost: boolean; through: boolean }
  status: 'fresh' | 'ready' | 'future' | 'readOnly' | { damaged: { backup: boolean } }
  copies: { extra: number; mode: Group['mode'] }
  shown: boolean
  tray: boolean
  canThrough: boolean
  canTopmost: boolean
}

export type Change = Partial<Info['preferences'] & {
  copies: Info['copies']
  restore: 'defaults' | 'backup'
}>
export type Action = 'settings' | 'show' | 'hide' | 'recall' | 'quit'
export const action = (action: Action) => invoke<void>('solo_action', { action })
export const change = (change: Change) => invoke<void>('solo_change', { change })

export async function info() {
  const state = await invoke<Info>('solo_info')
  const manifest = readSolo(JSON.stringify(state.manifest))
  bindSoloChannels(state.key)
  return { ...state, manifest }
}

export function profile({ manifest, preferences, copies, content }: Info): Profile {
  const { pet, release } = manifest
  return {
    id: 'pet-' + release, name: pet.name, enabled: true, appearance: pet.builtin, scale: preferences.scale,
    group: copies.extra ? { copies: Array<number>(copies.extra).fill(preferences.scale), mode: copies.mode } : undefined,
    shortcuts: pet.shortcuts, dialogue: { voice: pet.voice, idleSeconds: pet.idleSeconds },
    packId: content?.packId ?? null,
    modelSettings: content?.packId && content.model ? bindModel(content.packId, content.model, content.hasFlat, content.view) : undefined,
    previousLook: null, position: null, app: 'unbound', runtime: 'unbound',
    mode: 'manual', alerts: false, voice: '', accountRef: null, generation: 1, revision: 1,
  }
}

// Service and preference refreshes replace the host object. Keep one mask
// writer per WebView so a delayed cleanup cannot clear the new silhouette.
const setMask: NonNullable<Desktop['setMask']> = (rows, scale, rowCounts, columnHeight, bitmapWidth) => invoke('solo_hit_map', { rows, scale, rowCounts, columnHeight, bitmapWidth })

export function soloHost(pet: Profile, shortcut?: Desktop['shortcut'], quota = false, quiet = false): Desktop {
  return {
    shortcut,
    solo: { visual: pet, quota, quiet, exit: () => action('quit') },
    status: () => invoke('solo_status'),
    edge: request => invoke('solo_edge', { request }),
    edgeNear: (right, expanded) => invoke('solo_edge_near', { right, expanded }),
    watchRecall: clear => listen('edge-reset', clear, { target: getCurrentWindow().label }),
    list: async () => (await info()).shown ? [pet.id] : [],
    watch: changed => listen('solo-changed', changed),
    show: (id, shown) => id === pet.id && !shown ? action('hide') : Promise.reject(new Error('本窗口没有此权限')),
    petControl: action,
    drag: async () => {
      const ticket = await invoke<unknown>('solo_drag', { schema: 1 })
      if (ticket === null) return // System drag only, e.g. on Wayland.
      if (typeof ticket !== 'number' || !Number.isInteger(ticket) || ticket < 1 || ticket > 0xffff_ffff)
        throw Error('无法核对本次拖动。')
      return ticket
    },
    trackDrag: ({ schema, anchor, ticket }) => invoke('solo_track_drag', { request: { schema, anchor, ticket } }),
    confirmDrag: async ({ schema, ticket, grip, sample }) => {
      if (!ticket || grip) return false
      return await invoke<unknown>('solo_confirm_drag', { request: { schema, ticket, sample } }) === true
    },
    placeMembers: drag => invoke('solo_members', { drag }),
    watchScale: watchWindowScale,
    watchMove: moved => getCurrentWindow().onMoved(moved),
    setMask,
    interaction: (active, choice, focus) => invoke('solo_interaction', { active, choice, focus }),
  }
}
