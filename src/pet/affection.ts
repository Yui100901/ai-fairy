import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Preferences } from '../social/model'

interface Options {
  enabled: boolean
  available: boolean
  revision: string
  watch?: { id: number; playing: boolean; requestMs?:number; sulkMs?:number }
  temperament?: Preferences['temperament']
}

const invitations = {
  calm: '下一个轮到我吗？',
  playful: '这边还空着一个脑袋！',
  shy: '我也可以吗…',
  brave: '下一位，我！',
}

// The original social first-frame receipt carries the one native invitation.
// Repeated samples contain no timing grant, so cannot reopen the request.
export function useAffection({enabled,available,revision,watch,temperament}:Options) {
  const [phase,set] = useState<{id:number;requestMs:number;sulkMs:number}>()
  const [soothed,answer] = useState(false)
  const last = useRef<number>(undefined)
  const generation = useRef(0)
  const id = watch?.playing ? watch.id : undefined
  const requestMs=watch?.requestMs, sulkMs=watch?.sulkMs

  useLayoutEffect(()=>{
    last.current=undefined
    set(undefined)
    answer(false)
    return ()=>{generation.current++}
  },[revision,enabled])

  useLayoutEffect(()=>{
    if (!enabled || !available) {
      if (id!==undefined) last.current=id
      set(undefined)
      return
    }
    answer(false)
    if (id===undefined || last.current===id || !requestMs || !sulkMs) return
    last.current=id
    set({id,requestMs,sulkMs})
  },[enabled,available,id,requestMs,sulkMs])

  useLayoutEffect(()=>{
    if (!phase) return
    const timer=window.setTimeout(()=>set(phase.requestMs ? {...phase,requestMs:0} : undefined),
      phase.requestMs || phase.sulkMs)
    return ()=>window.clearTimeout(timer)
  },[phase])

  const head = useCallback((soothe:(id:number)=>Promise<boolean>)=>{
    if (!enabled || !phase) return false
    const token=++generation.current
    set(undefined)
    void soothe(phase.id).then(ok=>{if (token===generation.current) answer(ok)})
    return true
  },[enabled,phase])

  const reaction=enabled && available && phase
    ? phase.requestMs ? { action:'listening' as const, message:invitations[temperament ?? 'calm'] }
      : {action:'tired' as const,message:'哼，先歇一会儿…'}
    : undefined
  return { head, reaction, soothed:enabled && soothed }
}
