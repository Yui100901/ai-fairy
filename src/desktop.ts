import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { PetId } from './preview/model'
import type { ProfileApi } from './profiles/model'

import type { FollowApi } from './profiles/useFollow'

export interface Desktop {
  welcome?: boolean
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

export const desktop: Desktop | undefined = isTauri() ? {
  welcome: true,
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
  },
  profiles: {
    list: () => invoke('get_profiles'),
    visual: () => invoke('get_pet_visual'),
    update: (petId, revision, patch) => invoke('update_profile', { petId, revision, patch }),
    recover: source => invoke('recover_profiles', { source }),
    watch: notify => listen('profiles-changed', notify),
  },
} : undefined
