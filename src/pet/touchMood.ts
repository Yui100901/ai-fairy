import { useLayoutEffect, useRef, useState } from 'react'
import type { TouchContext } from './touchPsychology'

import { moods, type Mood } from '../appearance/touchLabels'
export { moods, type Mood } from '../appearance/touchLabels'
type Round = Awaited<ReturnType<TouchContext>>

// The timer only distinguishes a single click from chat and retires a
// painted expression. All gesture counting, phase edges and expiry are native.
export function useTouchMood(identity:string, enabled:boolean, busy:boolean,
  emit:(stage:Mood,round:number,hotspot?:string)=>void, context?:TouchContext) {
  const [state,set] = useState<Round>()
  const [feedback,show] = useState<Mood>()
  const pending = useRef<number>(undefined)
  const timer = useRef<number>(undefined)
  const generation = useRef(0)
  const receipts = useRef(Promise.resolve())
  const live = useRef({busy,emit,context})
  function cancel() { window.clearTimeout(pending.current); pending.current=undefined }
  useLayoutEffect(()=>{live.current={busy,emit,context}})
  useLayoutEffect(()=>{
    set(undefined)
    show(undefined)
    return ()=>{generation.current++;receipts.current=Promise.resolve();cancel();window.clearTimeout(timer.current)}
  },[enabled,identity,busy])
  useLayoutEffect(()=>{
    if (!state) return
    const id=window.setTimeout(()=>{set(undefined);show(undefined)},state.remainingMs)
    return ()=>window.clearTimeout(id)
  },[state])
  function feed(type:'poke'|'comfort',hotspot?:string,silent=false,ordinary?:()=>void) {
    const send=live.current.context
    if (!enabled || !send || live.current.busy || document.hidden) return false
    const serial=generation.current, at=performance.now()
    // Send each confirmed edge immediately. Preserve native announcement
    // order when several IPC replies settle in the same rendering turn.
    const reply=send(type).catch(()=>undefined)
    receipts.current=receipts.current.then(async()=>{
      const next=await reply
      if (generation.current!==serial || document.hidden || live.current.busy) return
      const remainingMs=(next?.remainingMs ?? 0) - (performance.now()-at)
      if (next && remainingMs<=0) return
      set(next && {...next,remainingMs})
      if (!next?.mood || !Object.hasOwn(moods,next.mood)) {
        // A confirmed fresh round retires the previous painted pose even
        // before the host has a new mood to announce.
        if (next) {
          window.clearTimeout(timer.current)
          show(undefined)
        }
        ordinary?.()
        return
      }
      if (!next.announce) return
      const mood=next.mood as Mood
      window.clearTimeout(timer.current)
      show(mood)
      timer.current=window.setTimeout(()=>show(undefined),1200)
      if (!silent) live.current.emit(mood,next.round,hotspot)
    })
    return true
  }
  function body(detail:number,ordinary:()=>void) {
    cancel()
    if (detail===1) pending.current=window.setTimeout(()=>{
      if (!document.hidden && !live.current.busy && !feed('poke',undefined,false,ordinary)) ordinary()
    },500)
  }
  return {enabled:enabled && !!context,state:enabled && !busy ? state:undefined,
    feedback:enabled && !busy ? feedback:undefined,body,feed,cancel}
}
