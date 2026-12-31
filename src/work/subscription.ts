import { useEffectEvent, useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { subscribe, type Update, type WorkApi } from './client'
import type { Action } from '../appearance/actions'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import { WorkBoard, type Phase, type WorkInput, type WorkFeed } from './model'
import { cueFor, readMapping, type VisualCue } from './visual'
import { localSignal } from '../runtime/signals'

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
    const signal = localSignal(id, 'work.phase')
    let active: Phase | undefined
    let hint: VisualCue | undefined
    let epoch = 0
    let closed = false
    let due = Infinity
    let unsubscribe: (() => void) | undefined

    function publish({ snapshot: snap, phases, resultAt, pulse }: Omit<Update, 'version'>) {
      if (closed) return
      const now = Date.now()
      // Force a separate commit for a native start/end pair captured in the
      // same scan. Otherwise React can batch the entire interruption away.
      if (pulse && !document.hidden && snap.updated !== undefined && snap.updated <= now && now - snap.updated < 3000)
        flushSync(() => change(id, pulse))
      if (closed) return
      if (snap.updated !== undefined) seen(true)
      total(snap.active)
      const { phase, active: running, tier: level, counts, detail, updated, expires, results } = snap
      observe?.(id, { phase, active: running, tier: level, counts, detail, updated, expires, results,
        runtime, generation, source: api ? 'local' : 'simulation' })
      const interrupt = api && running > 0 && (!active || active === 'done' || active === 'failed')
      const terminal = phase === 'done' || phase === 'failed'
      if (active !== phase || terminal || phases.length) { hint = undefined; epoch++ }
      active = phase
      due = expires ?? Infinity
      show(active)
      // The host supplies this opportunity only for a fresh terminal edge.
      const invite = resultAt !== undefined && terminal && !!signal.instant(resultAt, now)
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
      function display() {
        if (cue && !(cue.slot === 'single' && cue.atom === 'thinking')) change(id, active, invite, cue)
        else if (invite) change(id, active, true)
        else change(id, active)
      }
      // Separate adjacent native batches, too. Tauri can deliver both
      // callbacks in one JS turn after a brief scheduling delay.
      if (interrupt) flushSync(display)
      else display()
    }

    function stop(disconnected = false) {
      if (closed) return
      closed = true
      signal.end(Date.now())
      unsubscribe?.()
      window.removeEventListener('pagehide', error)
      observe?.(id, undefined, disconnected)
      change(id)
    }

    function error() {
      if (closed) return
      stop(true)
      failed()
    }

    if (api && runtime !== 'unbound') {
      window.addEventListener('pagehide', error)
      unsubscribe = subscribe(api, { petId: id, runtime, generation }, { opened, receive: publish, failed: error })
    } else {
      // Simulations have no native owner and keep their own presentation clock.
      const board = new WorkBoard(Date.now())
      let expiry: number | undefined
      function renderDemo() {
        if (closed) return
        const now = Date.now()
        publish({ snapshot: board.snapshot(now), phases: [] })
        window.clearTimeout(expiry)
        if (Number.isFinite(due)) expiry = window.setTimeout(renderDemo, Math.max(1, due - now))
      }
      function resume() {
        if (!document.hidden && Date.now() >= due) renderDemo()
      }
      document.addEventListener('visibilitychange', resume)
      window.addEventListener('focus', resume)
      window.addEventListener('pageshow', resume)
      observe?.(id, { ...board.snapshot(Date.now()), runtime, generation, source: 'simulation' })
      const release = register(id, (task, phase) => {
        if (closed) return
        const now = Date.now()
        board.accept([{ task, at: now, kind: phase === 'thinking' ? 'begin' : phase }], now)
        renderDemo()
      })
      unsubscribe = () => {
        release()
        window.clearTimeout(expiry)
        document.removeEventListener('visibilitychange', resume)
        window.removeEventListener('focus', resume)
        window.removeEventListener('pageshow', resume)
      }
    }
    return stop
  }, [id, runtime, generation, api, change, failed, register, enabled, observe])

  return { code, received, phase, count }
}
