import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

// The X11 host signals only its own composited pet window, never the house.
export const watchWindowScale = globalThis.navigator?.userAgent?.includes('Linux')
  ? (notify: () => void) => listen('pet-scale-changed', notify, { target: getCurrentWindow().label })
  : undefined
