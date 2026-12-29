import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { QuotaApi, Snapshot, SourceId } from '../quota/api'

// Serialize registrations, including React's mount/cleanup/remount cycle.
// A late cleanup can close only its own native channel. Reads still work
// if the host does not implement notification support.
type Signal = 'account' | 'limits' | 'disconnected'
let active: Promise<number | undefined> | undefined
export const quota: QuotaApi = {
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
  async read(runtime, petId) {
    const registration = runtime === 'codex' ? active : undefined
    const watchId = await registration
    if (registration && registration !== active) throw 'cancelled'
    return invoke<Snapshot>('read_quota', { runtime, watchId, petId })
  },
  watch: listener => listen<Snapshot>('quota-updated', ({ payload }) => listener(payload)),
}
