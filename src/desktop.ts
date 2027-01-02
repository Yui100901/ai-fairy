import { watchWindowScale } from './adapters/windowScale'
import { setInteraction } from './pet/interaction'
import type { DragCheck } from './pet/drag'
import type { PlaceMembers } from './pet/memberPlacement'
import { storyApi, type StoryApi } from './play/story'
import type { EdgeRequest, EdgeReply } from './pet/dock'
import { listRules, onCatalogChanged, type CatalogItem } from './appearance/catalog'
import type { Flight, ReleaseGrant, TossFinish, Vector } from './pet/gravity'
import type { SingleResolver } from './runtime/single'
import { studioApi } from './studio/api'
import type { StudioApi } from './studio/model'
import type { TtsApi } from './voice/tts'
import { ttsApi } from './voice/ttsApi'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { ChatApi } from './panels/chat/api'
import { cancelDelivery, sendChat } from './panels/chat/bridge'
import { quota } from './adapters/quota'
import type { QuotaApi } from './quota/api'
import { isPetId, type PetId, type Builtin } from './preview/model'
import type { ProfileApi, Visual } from './profiles/model'
import type { FollowApi } from './profiles/useFollow'

export type HouseCloseMode = 'tray' | 'quit'
export type HouseCloseNotice = 'minimized' | 'visible'
export interface HouseApi {
  closeMode(): Promise<HouseCloseMode>
  setCloseMode(mode: HouseCloseMode): Promise<void>
  watchCloseNotice(show: (notice: HouseCloseNotice) => void): Promise<() => void>
  quit(): Promise<void>
}

export interface Desktop {
  house?: HouseApi
  shortcut?(key: string, revision: number): Promise<CatalogItem>
  resolveSingle?: SingleResolver
  watchCatalog?: typeof onCatalogChanged
  solo?: { visual: Visual; quota?: boolean; quiet?: boolean; exit(): Promise<void> }
  story?: StoryApi
  life?: boolean
  welcome?: boolean
  status?: () => Promise<{
    mode: 'desktop' | 'wayland' | 'uncomposited' | 'compatibility'
    tray: boolean
    canPosition: boolean
    trackDrag?: boolean
    maxMaskScale?: 2
  }>
  edge?: (request: EdgeRequest) => Promise<EdgeReply>
  edgeNear?: (right: boolean, expanded: boolean) => Promise<boolean>
  watchRecall?: (clear: () => void) => Promise<() => void>
  petControl?: (action: 'settings' | 'recall') => Promise<void>
  studio?: StudioApi
  tts?: TtsApi
  chat?: ChatApi
  quota?: QuotaApi
  openActions?: () => Promise<void>
  watchActions?: (focus: (id: PetId) => void) => Promise<() => void>
  openChat?: () => Promise<void>
  watchChat?: (focus: (id: PetId) => void) => Promise<() => void>
  openOfficial?: (runtime: Builtin) => Promise<void>
  follow?: FollowApi
  list: () => Promise<PetId[]>
  watch: (changed: () => void) => Promise<() => void>
  show: (petId: PetId, visible: boolean) => Promise<void>
  // A standalone Windows or X11 host issues a one-shot proof for this particular drag.
  drag: () => Promise<void | number>
  trackDrag?: (request: { schema: 1; anchor: Vector; revision: number; ticket?: number }) => Promise<void>
  confirmDrag?: (request: DragCheck) => Promise<boolean | null>
  grip?: (anchor: Vector, revision: number) => Promise<boolean | null>
  releaseGrip?: (velocity: Vector, revision: number) => Promise<ReleaseGrant | undefined>
  toss?: (grant: ReleaseGrant, revision: number, started: (flight: Flight) => void) => Promise<TossFinish>
  watchScale?: typeof watchWindowScale
  watchMove?: (moved: () => void) => Promise<() => void>
  profiles?: ProfileApi
  hideAll?: () => Promise<void>
  showAll?: () => Promise<void>
  recall?: () => Promise<void>
  resize?: () => Promise<void>
  placeMembers?: PlaceMembers
  setMask?: (rows: number[][], scale?: 2, rowCounts?: number[], columnHeight?: number, bitmapWidth?: number) => Promise<void>
  recheckMask?: () => Promise<void>
  interaction?: (active: boolean, choice?: boolean, focus?: boolean) => Promise<void>
}

const sendPetControl = (action: 'settings' | 'recall' | 'actions') => invoke<void>('pet_control', { action })
type Stamp = { schema: 1; requestId: number; revision: number }
type TossSignal = Stamp & ({ kind: 'start'; flight: Flight } |
  { kind: 'progress'; progress: NonNullable<Flight['progress']> })

function validGrant(grant: ReleaseGrant | null, revision: number): grant is ReleaseGrant {
  return !!grant && grant.schema === 1 && grant.revision === revision && typeof grant.fast === 'boolean' &&
    Number.isInteger(grant.requestId) && grant.requestId > 0 && grant.requestId <= 0xffff_ffff
}
async function releaseGrip(velocity: Vector, revision: number) {
  const grant = await setInteraction(false, undefined, { schema: 1, revision, velocity })
  return validGrant(grant, revision) ? grant : undefined
}
async function toss(grant: ReleaseGrant, revision: number, started: (flight: Flight) => void): Promise<TossFinish> {
  if (!validGrant(grant, revision)) return { status: 'cancelled' }
  const { requestId } = grant
  const current = (msg: Stamp) => msg.schema === 1 && msg.revision === revision && msg.requestId === requestId
  let flight: Flight | undefined
  let done = false
  const channel = new Channel<TossSignal>(msg => {
    if (done || !current(msg)) return
    if (msg.kind === 'start') {
      if (flight || !msg.flight.progress) return
      flight = msg.flight
    } else {
      if (!flight?.progress || msg.kind !== 'progress' || msg.progress.step <= flight.progress.step) return
      flight = { ...flight, progress: msg.progress }
    }
    started(flight)
  })
  try {
    const reply = await invoke<Stamp & TossFinish>('toss_pet', { revision, schema: 1, requestId, started: channel })
    if (!current(reply) || (!flight && reply.status !== 'blocked')) return { status: 'cancelled' }
    return reply
  } finally { done = true }
}

export const desktop: Desktop | undefined = isTauri() ? {
  shortcut: (key, revision) => invoke('get_pet_shortcut', { key, revision }),
  watchCatalog: onCatalogChanged,
  story: storyApi,
  welcome: true,
  life: true,
  studio: studioApi,
  tts: ttsApi,
  status: () => invoke('desktop_status'),
  house: {
    closeMode: () => invoke('house_close_mode'),
    setCloseMode: mode => invoke('set_house_close_mode', { mode }),
    watchCloseNotice: show => listen<HouseCloseNotice>('house-close-notice', ({ payload }) => {
      if (payload === 'minimized' || payload === 'visible') show(payload)
    }, { target: 'main' }),
    quit: () => invoke('quit_fairy'),
  },
  edge: request => invoke('pet_edge', { request }),
  edgeNear: (right, expanded) => invoke('pet_edge_near', { right, expanded }),
  watchRecall: clear => listen('edge-reset', clear, { target: getCurrentWindow().label }),
  petControl: sendPetControl,
  // Native commands resolve the calling window in the live registry.
  openActions: () => sendPetControl('actions'),
  watchActions: focus => listen<PetId>('open-pet-actions', ({ payload }) => {
    if (isPetId(payload)) focus(payload)
  }, { target: 'main' }),
  openChat: () => invoke('open_pet_chat'),
  watchChat: focus => listen<PetId>('open-chat', ({ payload }) => {
    if (isPetId(payload)) focus(payload)
  }),
  openOfficial: runtime => invoke('open_official_app', { runtime }),
  chat: {
    send: sendChat,
    cancel: request => {
      cancelDelivery(request.requestId)
      return invoke('cancel_chat', { request })
    },
    reset: target => invoke('reset_chat', { target }),
  },
  quota,
  list: () => invoke('list_visible_pets'),
  watch: changed => listen('pets-changed', changed),
  show: (petId, visible) => invoke('set_pet_visible', { petId, visible }),
  drag: () => getCurrentWindow().startDragging(),
  trackDrag: ({ schema, anchor, revision }) => invoke('track_pet_drag', { request: { schema, anchor, revision } }),
  confirmDrag: async request => {
    const moved = await invoke<unknown>('confirm_pet_drag', { request })
    return moved === null ? null : moved === true
  },
  grip: (anchor, revision) => invoke('track_grip', { anchor, revision }),
  releaseGrip, toss,
  watchScale: watchWindowScale,
  watchMove: moved => getCurrentWindow().onMoved(moved),
  hideAll: () => invoke('hide_all_pets'),
  showAll: () => invoke('show_all_pets'),
  recall: () => invoke('recall_pets'),
  resize: () => invoke('resize_pet'),
  placeMembers: drag => invoke('place_members', { drag }),
  setMask: (rows, scale, rowCounts, columnHeight, bitmapWidth) => invoke('set_pet_hit_map', { rows, scale, rowCounts, columnHeight, bitmapWidth }),
  recheckMask: navigator.userAgent.includes('Windows') ? () => invoke('recheck_pet_hit_map') : undefined,
  interaction: async (active, choice, focus) => { await setInteraction(active, choice, undefined, focus) },
  follow: {
    status: () => invoke('get_follow_state'),
    watch: notify => listen('follow-changed', notify),
    setAutostart: enabled => invoke('set_autostart', { enabled }),
    setQuiet: enabled => invoke('set_follow_quiet', { enabled }),
    setExecutable: (appId, clear) => invoke('set_follow_executable', { appId, clear }),
  },
  profiles: {
    listRules,
    list: () => invoke('get_profiles'),
    editRoster: (revision, edit) => invoke('edit_roster', { revision, edit }),
    saveChat: (revision, edit) => invoke('save_chat', { revision, edit }),
    chatStatus: () => invoke('chat_status'),
    testChat: (revision, test) => invoke('test_chat', { revision, ...test }),
    editStudio: (revision, edit) => invoke('edit_studio', { revision, edit }),
    saveTts: (config, change) => invoke('save_tts', { config, change }),
    visual: () => invoke('get_pet_visual'),
    update: (petId, revision, patch) => invoke('update_profile', { petId, revision, patch }),
    updateGroup: (petId, revision, edit) => invoke('update_group', { petId, revision, edit }),
    recover: source => invoke('recover_profiles', { source }),
    watch: notify => listen('profiles-changed', notify),
  },
} : undefined
