import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { nativeCalendar } from './client'

interface Probe { ticket: number; revision: number }

// No message, actor ID or diary is sent to a candidate. The host derives the
// opening and original identity from Tauri's actual invoking window.
export function listenCalendar(revision: number, available: () => boolean) {
  if (!nativeCalendar()) return
  let live = true
  const pending = listen<Probe>('calendar-offer', ({ payload }) => {
    if (!live) return
    const accepted = payload.revision === revision && available()
    void invoke('calendar_vote', { ticket: payload.ticket, accepted }).catch(() => {})
  }, { target: getCurrentWindow().label }).catch(() => undefined)
  return () => {
    live = false
    void pending.then(stop => stop?.())
  }
}
