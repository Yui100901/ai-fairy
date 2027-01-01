import type { Plan } from './pack'
import type { Scene } from './three'

// One controller owns both the imported GLB/VRM and the pool reservation.
// A scene can outlive its action clock, never its authorized display.
export function sceneLifetime(lost: (reason: string) => void) {
  const controller = new AbortController()
  const owner = { controller, lost, report: (reason: string) => owner.lost(reason) }
  return owner
}

export interface ModelOpening {
  take(packId: string, plan: Plan): { scene: Scene; owner: ReturnType<typeof sceneLifetime> } | undefined
  dispose(): void
}

export function revisionOf(packId: string, plan: Plan) {
  const binding = plan.modelBinding
  if (binding && (binding.packId !== packId || binding.revision !== plan.modelRevision)) return
  return plan.modelRevision
}

// Keep the last *live* pose until the next authorized plan resolves. There is
// no new paint, marker or action receipt during this interval. An interrupted
// sequence of requests has one deadline, independent of response order.
export function modelSwitch(invalidate: (reason?: string) => void) {
  let held: ModelOpening | undefined
  let timer: number | undefined
  let deadline = 0

  function clear() {
    if (!held) return false
    const old = held
    held = undefined
    window.clearTimeout(timer)
    old.dispose()
    return true
  }
  function expire(reason?: string) {
    if (clear()) invalidate(reason)
  }

  return {
    get pending() { return !!held },
    clear,
    expire,
    begin(freeze?: (expire: (reason: string) => void) => ModelOpening | undefined) {
      if (held && performance.now() >= deadline) {
        expire()
        return false
      }
      if (!held) {
        const source = freeze?.(reason => { if (held === source) expire(reason) })
        if (source) {
          held = source
          deadline = performance.now() + 400
          timer = window.setTimeout(() => { if (source === held) expire() }, 400)
        }
      }
      return !!held
    },
    take(packId: string, plan: Plan) {
      // The WebView can drain a late IPC reply before its overdue timer.
      const next = held && performance.now() < deadline ? held.take(packId, plan) : undefined
      if (next) clear()
      else expire()
      return next
    },
  }
}
