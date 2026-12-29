import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { ChatApi } from './panels/chat/api'
import { isRuntime, type QuotaApi, type Snapshot, type SourceId } from './panels/quota/api'
import type { PetId } from './preview/model'
import type { ProfileApi } from './profiles/model'
import type { FollowApi } from './profiles/useFollow'

export interface Desktop {
  welcome?: boolean
  status?: () => Promise<{
    mode: 'desktop' | 'wayland' | 'uncomposited' | 'compatibility'
    tray: boolean
    canPosition: boolean
  }>
  petControl?: (action: 'settings' | 'recall' | 'quit') => Promise<void>
  chat?: ChatApi
  quota?: QuotaApi
  openChat?: () => Promise<void>
  watchChat?: (focus: (id: PetId) => void) => Promise<() => void>
  openOfficial?: (runtime: PetId) => Promise<void>
  follow?: FollowApi
  list: () => Promise<PetId[]>
  watch: (changed: () => void) => Promise<() => void>
  show: (petId: PetId, visible: boolean) => Promise<void>
  drag: () => Promise<void>
  watchMove?: (moved: () => void) => Promise<() => void>
  profiles?: ProfileApi
  recall?: () => Promise<void>
  resize?: () => Promise<void>
  setMask?: (rows: number[][]) => Promise<void>
  interaction?: (active: boolean) => Promise<void>
}

// Serialize registrations, including React's mount/cleanup/remount cycle.
// A late cleanup can close only its own native channel. Reads still work
// if the host does not implement notification support.
type Signal = 'account' | 'limits' | 'disconnected'
let active: Promise<number | undefined> | undefined
const quota: QuotaApi = {
  sources: () => invoke<SourceId[]>('quota_sources'),
  async observe(listener) {
    const previous = active
    const events = new Channel<Signal>(kind => {
      if (active === registration) listener(kind)
    })
    const registration = Promise.resolve(previous).then(() =>
      invoke<number>('watch_quota', { events })).catch(() => undefined)
    active = registration
    const watchId = await registration
    return () => {
      if (active === registration) active = undefined
      if (watchId != null) void invoke('stop_quota_watch', { watchId }).catch(() => {})
    }
  },
  async read(runtime) {
    if (!isRuntime(runtime)) return invoke<Snapshot>('read_plan', { source: runtime })
    const registration = runtime === 'codex' ? active : undefined
    const watchId = await registration
    if (registration && registration !== active) throw 'cancelled'
    return invoke<Snapshot>('read_quota', { runtime, watchId })
  },
  watch: listener => listen<Snapshot>('quota-updated', ({ payload }) => listener(payload)),
}

export const desktop: Desktop | undefined = isTauri() ? {
  welcome: true,
  status: () => invoke('desktop_status'),
  petControl: action => invoke('pet_control', { action }),
  // The native command derives the pet id from its own window label.
  openChat: () => invoke('open_pet_chat'),
  watchChat: focus => listen<PetId>('open-chat', ({ payload }) => {
    if (payload === 'codex' || payload === 'antigravity' || payload === 'dsh') focus(payload)
  }),
  openOfficial: runtime => invoke('open_official_app', { runtime }),
  chat: {
    send: (request, text, onDelta) => {
      const stream = new Channel<string>(onDelta)
      return invoke('send_chat', { request, text, stream })
    },
    cancel: request => invoke('cancel_chat', { request }),
    reset: target => invoke('reset_chat', { target }),
  },
  quota,
  list: () => invoke('list_visible_pets'),
  watch: changed => listen('pets-changed', changed),
  show: (petId, visible) => invoke('set_pet_visible', { petId, visible }),
  drag: () => getCurrentWindow().startDragging(),
  watchMove: moved => getCurrentWindow().onMoved(moved),
  recall: () => invoke('recall_pets'),
  resize: () => invoke('resize_pet'),
  setMask: rows => invoke('set_pet_hit_map', { rows }),
  interaction: active => invoke('set_pet_interaction', { active }),
  follow: {
    status: () => invoke('get_follow_state'),
    watch: notify => listen('follow-changed', notify),
    setAutostart: enabled => invoke('set_autostart', { enabled }),
    setQuiet: enabled => invoke('set_follow_quiet', { enabled }),
    setExecutable: (appId, clear) => invoke('set_follow_executable', { appId, clear }),
  },
  profiles: {
    list: () => invoke('get_profiles'),
    visual: () => invoke('get_pet_visual'),
    update: (petId, revision, patch) => invoke('update_profile', { petId, revision, patch }),
    recover: source => invoke('recover_profiles', { source }),
    watch: notify => listen('profiles-changed', notify),
  },
} : undefined
