import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { PetId } from './preview/model'

export interface Desktop {
  list: () => Promise<PetId[]>
  watch: (changed: () => void) => Promise<() => void>
  show: (petId: PetId, visible: boolean) => Promise<void>
  drag: () => Promise<void>
}

export const desktop: Desktop | undefined = isTauri() ? {
  list: () => invoke('list_visible_pets'),
  watch: changed => listen('pets-changed', changed),
  show: (petId, visible) => invoke('set_pet_visible', { petId, visible }),
  drag: () => getCurrentWindow().startDragging(),
} : undefined
