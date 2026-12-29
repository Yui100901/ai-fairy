import { useLayoutEffect, useState } from 'react'
import type { Builtin, PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import { WorkBoard, type Phase } from './model'
import { localSignal } from '../runtime/signals'

interface Binding { petId: PetId; runtime: Builtin; generation: number }
export interface WorkApi {
  open: (binding: Binding) => Promise<string>
  poll: (code: string) => Promise<unknown[]>
  close: (code: string) => Promise<void>
}

interface SessionProps {
  pet: Pick<Profile, 'id' | 'runtime' | 'generation'>
  api?: WorkApi
  change: (id: PetId, phase?: Phase, invite?: boolean) => void
  register: (id: PetId, run: (task: number, phase: Phase) => void) => () => void
}

export function useSubscription({ pet, api, change, register, enabled, failed }: SessionProps & { enabled: boolean; failed: () => void }) {
  const { id, runtime, generation } = pet
  const [code, opened] = useState('')
  const [received, seen] = useState(false)
  const [phase, show] = useState<Phase>()

  useLayoutEffect(() => {
    opened('')
    seen(false)
    show(undefined)
    if (!enabled) return
    const board = new WorkBoard(Date.now())
    const signal = localSignal(id, 'work.phase')
    let active: Phase | undefined
    let closed = false
    let channel: string | undefined
    let expiry: number | undefined
    let due = Infinity
    let polling: number | undefined
    let unsubscribe: (() => void) | undefined

    function publish() {
      if (closed) return
      const now = Date.now()
      const next = board.current(now)
      const terminal = next.phase === 'done' || next.phase === 'failed'
      if (active !== next.phase || terminal) signal.end(now)
      active = next.phase
      if (active && !terminal && !signal.extend(now, next.expires)) active = undefined
      show(active)
      // Use the original event time. A visible but late completion, a
      // simulation or an unmasked older result cannot invite another pet.
      const at = api && terminal && active ? board.takeResultAt(active, now) : undefined
      if (at !== undefined && signal.instant(at, now)) change(id, active, true)
      else change(id, active)
      window.clearTimeout(expiry)
      due = next.expires
      if (Number.isFinite(due)) expiry = window.setTimeout(publish, due - now)
    }

    function resume() {
      // Timers can be suspended while wall-clock deadlines continue to pass.
      if (!document.hidden && Date.now() >= due) publish()
    }

    function stop() {
      if (closed) return
      closed = true
      signal.end(Date.now())
      unsubscribe?.()
      window.clearTimeout(expiry)
      window.clearTimeout(polling)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      change(id)
      if (channel) void api?.close(channel).catch(() => {})
    }

    function error() {
      if (closed) return
      stop()
      failed()
    }

    async function poll() {
      if (!api || !channel || closed) return
      try {
        const batch = await api.poll(channel)
        if (closed) return
        const now = Date.now()
        const accepted = board.accept(batch, now)
        if (accepted) seen(true)
        if (accepted || now >= due) publish()
        polling = window.setTimeout(poll, 1000)
      } catch { error() }
    }

    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    if (api && runtime !== 'unbound') {
      void api.open({ petId: id, runtime, generation }).then(value => {
        if (closed) return api.close(value)
        channel = value
        opened(value)
        void poll()
      }).catch(error)
    } else {
      unsubscribe = register(id, (task, phase) => {
        if (closed) return
        const now = Date.now()
        board.accept([{ task, at: now, kind: phase === 'thinking' ? 'begin' : phase }], now)
        publish()
      })
    }
    return stop
  }, [id, runtime, generation, api, change, failed, register, enabled])

  return { code, received, phase }
}
