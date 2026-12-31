import { useCallback, useLayoutEffect, useRef } from 'react'
import type { LiftInput } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { newId } from '../studio/model'
import { stimulate, type LiveMind, type Plan } from '../psychology/bridge'
import type { EventKind } from '../psychology/engine'

export type TouchContext = (touch:'poke'|'comfort') => Promise<NonNullable<Plan['single']>['touch']>

const liftEvents: Partial<Record<LiftInput['phase'], EventKind>> = {
  lift:'lift.start', shake:'lift.shake.confirmed', long:'lift.held',
}

export function useTouchPsychology(visual: Visual, mind: LiveMind | undefined, pose: LiftInput | undefined,
  enabled: boolean) {
  const owner = [visual.id,visual.revision,mind?.revision,enabled].join('/')
  const generation = useRef(0)
  const lift = useRef<{round:number; id:string; sent:Set<EventKind>}>(undefined)
  useLayoutEffect(() => {
    lift.current = undefined
    return () => { generation.current++ }
  },[owner])

  const send = useCallback(async(kind: EventKind, sessionId?: string, watchId?:number) => {
    if (!mind || !enabled || document.hidden) return
    const token = generation.current
    const eventId=kind==='lift.start' && sessionId ? sessionId : newId()
    const ticket=await stimulate(visual,kind,eventId,{sessionId,watchId})
    if (ticket?.revision===mind.revision && generation.current===token && !document.hidden) return ticket.single
  },[mind,enabled,visual])
  useLayoutEffect(() => {
    if (!pose || !enabled || !mind) { lift.current=undefined; return }
    if (pose.phase === 'lift' && lift.current?.round !== pose.round) {
      lift.current = {round:pose.round,id:newId(),sent:new Set()}
    }
    const action = liftEvents[pose.phase]
    const active = lift.current
    if (!active || active.round !== pose.round || !action || active.sent.has(action)) return
    active.sent.add(action)
    void send(action,active.id)
  },[owner,pose?.phase,pose?.round])
  const touch:TouchContext|undefined = mind && enabled
    ? async type => (await send(type==='poke'?'touch.poke.confirmed':'touch.soothe.confirmed'))?.touch : undefined
  return {
    touch,
    sootheWatch: useCallback(async(id:number) =>
      !!(await send('touch.soothe.confirmed','watch-'+id,id))?.soothed,[send]),
    // Pass this handle to the single physical completion callback. Neither
    // releasing the pointer nor launching a flight authorizes a new choice.
    release(gentle:boolean) {
      const active = lift.current
      lift.current = undefined
      if (!active) return
      if (gentle) void send('lift.release.gentle',active.id)
      return active.id
    },
  }
}
