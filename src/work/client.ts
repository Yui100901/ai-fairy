import { Channel, invoke } from '@tauri-apps/api/core'
import type { Builtin, PetId } from '../preview/model'
import type { Phase, WorkSnapshot } from './model'

interface Binding { petId: PetId; runtime: Builtin; generation: number }
interface Handle { code: string; lease: string }
export interface Update {
  version: number
  snapshot: WorkSnapshot
  phases: { stage: Phase; proof: string }[]
  pulse?: Phase
  resultAt?: number
  closed?: boolean
}
export interface WorkApi {
  open: (binding: Binding) => Promise<Handle>
  watch: (lease: string, consumer: string, receive: (update: Update) => void) => Promise<void>
  unwatch: (lease: string, consumer: string) => Promise<void>
  close: (lease: string) => Promise<void>
}

export const nativeWork: WorkApi = {
  open: ({ petId, runtime, generation }) => invoke('open_work', { petId, runtime, generation }),
  watch(lease, consumer, receive) {
    const stream = new Channel<Update>(receive)
    return invoke('watch_work', { lease, consumer, stream })
  },
  unwatch: (lease, consumer) => invoke('unwatch_work', { lease, consumer }),
  close: lease => invoke('close_work', { lease }),
}

// In the recipient the native permission panel owns the source. Retiring a
// presentation closes only its stream, never another consumer's grant.
export const soloWork: WorkApi = {
  open: async ({ generation }) => ({ code: '', lease: String(generation) }),
  watch(lease, consumer, receive) {
    const stream = new Channel<Update>(receive)
    return invoke('solo_work', { grant: Number(lease), consumer, stream })
  },
  unwatch: (lease, consumer) => invoke('solo_work_unwatch', { grant: Number(lease), consumer }),
  close: async () => {},
}

interface Listener {
  opened: (code: string) => void
  receive: (update: Update) => void
  failed: () => void
}

// Channel order is per attachment. A replacement reuses the consumer id but
// retires the old callback immediately, including any pending watch rejection.
export function subscribe(api: WorkApi, binding: Binding, listener: Listener) {
  const consumer = crypto.randomUUID()
  let live = true
  let epoch = 0
  let version = 0
  let checkedExpiry = 0
  let lease: string | undefined
  let attaching = false
  let retired = false

  function release() {
    if (lease === undefined) return
    const current = lease
    if (!attaching) {
      lease = undefined
      void api.unwatch(current, consumer).catch(() => {})
    }
    // Navigation may discard the unwatch reply. Retire the house lease
    // immediately. In solo the settings grant lives on and close is a no-op.
    if (!retired) {
      retired = true
      void api.close(current).catch(() => {})
    }
  }
  function stop() {
    if (!live) return
    live = false
    // Only unwatch needs to wait for registration (including in solo).
    release()
  }
  function fail() {
    if (!live) return
    stop()
    listener.failed()
  }
  async function attach(token: string) {
    const serial = ++epoch
    let replay = true
    attaching = true
    try {
      await api.watch(token, consumer, update => {
        if (!live || epoch !== serial) return
        attaching = false
        if (update.closed || !Number.isSafeInteger(update.version) || update.version < 1) return fail()
        if (update.version < version) return
        if (update.version === version) { replay = false; return }
        // A suspended WebView can receive a buffered, expired frame before
        // the current one. Ask the source once, without a page expiry timer.
        const expired = update.snapshot.expires !== undefined && update.snapshot.expires <= Date.now()
        if (expired && update.version === checkedExpiry) {
          version = update.version
          replay = false
          return
        }
        if (expired || !replay && update.version !== version + 1) {
          if (expired) checkedExpiry = update.version
          void attach(token)
          return
        }
        version = update.version
        // A full snapshot restores the current appearance only. Never replay
        // psychology proofs, invitations or superseded short activity.
        const initial = replay
        replay = false
        listener.receive(initial ? { version, snapshot: update.snapshot, phases: [] } : update)
      })
    } catch { if (serial === epoch) fail() }
    finally {
      if (serial === epoch) {
        attaching = false
        if (!live) release()
      }
    }
  }
  void api.open(binding).then(handle => {
    if (!live) return api.close(handle.lease)
    lease = handle.lease
    listener.opened(handle.code)
    return attach(lease)
  }).catch(fail)
  return stop
}
