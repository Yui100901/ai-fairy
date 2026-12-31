import { useEffectEvent, useLayoutEffect, useState } from 'react'
import type { Action } from '../appearance/actions'
import type { Builtin, PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import { WorkBoard, type Phase, type WorkInput, type WorkFeed } from './model'
import { cueFor, readMapping, type VisualCue } from './visual'
import { localSignal } from '../runtime/signals'

interface Binding { petId: PetId; runtime: Builtin; generation: number }
export interface WorkApi {
  open: (binding: Binding) => Promise<string>
  poll: (code: string) => Promise<unknown[]>
  close: (code: string) => Promise<void>
}

export type Observe = (id: PetId, feed?: WorkFeed, disconnected?: boolean) => void
interface SessionProps {
  observe?: Observe
  phaseEvent?: (phase:Phase, proof:string, allowPose:boolean) => Promise<Action|undefined> | undefined
  pet: Pick<Profile, 'id' | 'runtime' | 'generation'>
  api?: WorkApi
  change: (id: PetId, phase?: Phase, invite?: boolean, cue?: VisualCue) => void
  register: (id: PetId, run: (task: number, phase: WorkInput) => void) => () => void
}

export function useSubscription({ pet, api, change, register, enabled, failed, observe, phaseEvent }: SessionProps & { enabled: boolean; failed: () => void }) {
  const { id, runtime, generation } = pet
  const [code, opened] = useState('')
  const [received, seen] = useState(false)
  const [phase, show] = useState<Phase>()
  const [count, total] = useState(0)
  const report = useEffectEvent((stage:Phase, proof:string, allow:boolean) => phaseEvent?.(stage,proof,allow))

  useLayoutEffect(() => {
    opened('')
    seen(false)
    total(0)
    show(undefined)
    if (!enabled) return
    const board = new WorkBoard(Date.now())
    const signal = localSignal(id, 'work.phase')
    let active: Phase | undefined
    let hint: VisualCue | undefined
    let epoch = 0
    let closed = false
    let channel: string | undefined
    let expiry: number | undefined
    let due = Infinity
    let polling: number | undefined
    let unsubscribe: (() => void) | undefined

    function publish() {
      if (closed) return
      const now = Date.now()
      const snap = board.snapshot(now)
      const next = { phase: snap.phase, expires: snap.expires ?? Infinity }
      total(snap.active)
      observe?.(id, { ...snap, runtime, generation, source: api ? 'local' : 'simulation' })
      const terminal = next.phase === 'done' || next.phase === 'failed'
      const phases = board.takePhases()
      if (active !== next.phase || terminal || phases.length) { hint = undefined; epoch++ }
      if (active !== next.phase || terminal) signal.end(now)
      active = next.phase
      if (active && !terminal && !signal.extend(now, next.expires)) active = undefined
      show(active)
      // Use the original event time. A visible but late completion, a
      // simulation or an unmasked older result cannot invite another pet.
      const at = api && terminal && active ? board.takeResultAt(active, now) : undefined
      const invite = at !== undefined && !!signal.instant(at, now)
      const mapping = readMapping(id)
      const fallback = active ? cueFor(snap, mapping) : undefined
      const tier = snap.tier >= 3 ? 'group' : snap.tier === 2 ? 'double' : 'single'
      const fixed = !!(active && mapping[active] || mapping[tier] || fallback && mapping[fallback.slot])
      const cue = !fixed && hint && hint.slot === fallback?.slot ? hint : fallback
      if (api && !document.hidden) for (const [index,{stage,proof}] of phases.entries()) {
        const allow = stage === active && (stage === 'busy' || stage === 'thinking') &&
          !fixed && !!fallback && !phases.slice(index+1).some(edge=>edge.stage===stage)
        const request = report(stage,proof,allow)
        if (!allow || !request || !fallback) continue
        const serial = epoch
        void request.then(atom => {
          if (!atom || closed || document.hidden || serial !== epoch || stage !== active ||
              Date.now() >= Math.min(now + 3000,due)) return
          const latest = readMapping(id)
          if (latest[stage] || latest[tier] || latest[fallback.slot]) return
          hint = {slot:fallback.slot,atom}
          change(id,stage,false,hint)
        })
      }
      if (cue && !(cue.slot === 'single' && cue.atom === 'thinking')) change(id, active, invite, cue)
      else if (invite) change(id, active, true)
      else change(id, active)
      window.clearTimeout(expiry)
      due = next.expires
      if (Number.isFinite(due)) expiry = window.setTimeout(publish, due - now)
    }

    function resume() {
      // Timers can be suspended while wall-clock deadlines continue to pass.
      if (!document.hidden && Date.now() >= due) publish()
    }

    function stop(disconnected = false) {
      if (closed) return
      closed = true
      signal.end(Date.now())
      unsubscribe?.()
      window.clearTimeout(expiry)
      window.clearTimeout(polling)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      observe?.(id, undefined, disconnected)
      change(id)
      if (channel) void api?.close(channel).catch(() => {})
    }

    function error() {
      if (closed) return
      stop(true)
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
    observe?.(id, { ...board.snapshot(Date.now()), runtime, generation, source: api ? 'local' : 'simulation' })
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
  }, [id, runtime, generation, api, change, failed, register, enabled, observe])

  return { code, received, phase, count }
}
