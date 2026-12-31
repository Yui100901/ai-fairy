import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { LiftInput } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { newId } from '../studio/model'
import { stimulate, type LiveMind } from '../psychology/live'
import type { PsychologyModule } from '../psychology/config'
import type { EventKind, MindState } from '../psychology/engine'
import type { Snapshot } from '../psychology/repository'

export interface TouchMind {
  module: PsychologyModule
  state: MindState
  snapshot?: Pick<Snapshot, 'module' | 'local'>
}
export interface TouchContext {
  mind: TouchMind
  confirm(touch: 'poke' | 'comfort', round: number | undefined, quick: number): void
}

const liftEvents: Partial<Record<LiftInput['phase'], EventKind>> = {
  lift:'lift.start', shake:'lift.shake.confirmed', long:'lift.held',
}
const bound = (value: number) => Math.min(1,Math.max(0,value))

// A local fixed value or an explicit template value replaces that curve.
// The stage counter never writes a mood back into the emotion vector.
export function touchSettings(mind: TouchMind, quick: number) {
  const {module,state,snapshot} = mind
  const fixed = (key: 'anger' | 'cling' | 'patience') => {
    const local = snapshot?.local.overrides?.[key]?.mode
    if (local) return local !== 'relative'
    return (snapshot ? snapshot.module : module)?.behavior?.[key] !== undefined
  }
  const settings = module.behavior
  const urgency = Math.min(1,Math.max(0,quick-1)/8)
  const pressure = .2*urgency + .35*state.emotion.anger/100 - .15*state.mood.valence/100
  const patience = settings?.patience ?? 13
  const anger = settings?.anger ?? state.traits.sensitivity/100
  const cling = settings?.cling ?? state.traits.attachment/100
  return {
    patience:patience && Math.min(24,Math.max(5,Math.round(patience*(fixed('patience') ? 1 : 1-pressure*.5)))),
    anger:bound(anger + (fixed('anger') ? 0 : pressure)),
    cling:bound(cling + (fixed('cling') ? 0 : (state.emotion.affection-state.emotion.fear)/250)),
    calmMs:settings?.calmMs ?? 60_000,
    comfort:settings?.comfort ?? 2,
  }
}

export function useTouchPsychology(visual: Visual, initial: LiveMind | undefined, pose: LiftInput | undefined,
  enabled: boolean) {
  const [latest,set] = useState<LiveMind>()
  const owner = [visual.id,visual.revision,initial?.snapshot.revision,enabled].join('/')
  const generation = useRef(0)
  const session = useRef<{round:number; id:string}>(undefined)
  const lift = useRef<{round:number; id:string; sent:Set<EventKind>}>(undefined)
  const mind = initial && latest && latest.state.owner === initial.state.owner &&
    latest.snapshot.revision === initial.snapshot.revision && latest.state.version > initial.state.version ? latest : initial
  useLayoutEffect(() => {
    session.current = lift.current = undefined
    set(undefined)
    return () => { generation.current++ }
  },[owner])

  const send = useCallback((kind: EventKind, sessionId?: string, intensity?: number) => {
    if (!mind || !enabled || document.hidden) return
    const token = generation.current
    void stimulate(visual,kind,newId(),{sessionId},{intensity}).then(next => {
      if (next && generation.current === token) set(next)
    })
  },[mind,enabled,visual])
  useLayoutEffect(() => {
    if (!pose || !enabled || !mind) return
    if (pose.phase === 'lift' && lift.current?.round !== pose.round) {
      lift.current = {round:pose.round,id:newId(),sent:new Set()}
    }
    const action = liftEvents[pose.phase]
    const active = lift.current
    if (!active || active.round !== pose.round || !action || active.sent.has(action)) return
    active.sent.add(action)
    send(action,active.id)
  },[owner,pose?.phase,pose?.round])
  const touch: TouchContext | undefined = mind && enabled ? {
    mind,
    confirm(type,round,quick) {
      if (type === 'comfort' && round === undefined) return send('pet.head')
      if (round === undefined) return
      if (session.current?.round !== round) session.current = {round,id:newId()}
      send(type === 'poke' ? 'touch.poke.confirmed' : 'touch.soothe.confirmed',
        session.current.id,Math.min(100,quick*12))
    },
  } : undefined
  return {
    mind, touch,
    sootheWatch: useCallback((id: number) => send('touch.soothe.confirmed','watch-' + id),[send]),
    release() {
      const active = lift.current
      if (!active || active.sent.has('lift.release.gentle')) return
      active.sent.add('lift.release.gentle')
      send('lift.release.gentle',active.id)
    },
  }
}
