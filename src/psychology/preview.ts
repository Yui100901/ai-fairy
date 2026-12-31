import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import type { Setting, Traits } from './config'
import type { Snapshot } from './repository'

interface Preview {
  traits: Traits
  settings: Record<Setting,{value:number;off:boolean;steps:{source:string;value:number}[]}>
  rolled?: Traits
}

// Draft-only query. There is deliberately no pet ID or commit capability.
export function previewDraft({module,local}:Snapshot, seed?:number) {
  const offsets=undefined
  return invoke<Preview>('preview_psychology',{module,local,offsets,seed})
}
export function usePreview(draft: Snapshot) {
  const [result,set]=useState<{draft:Snapshot;view?:Preview}>()
  useEffect(()=>{
    if(!isTauri() || !draft.module || draft.problem)return
    let current=true
    const timer=setTimeout(()=>{
      void previewDraft(draft).then(view=>{if(current)set({draft,view})},()=>{if(current)set({draft})})
    },120)
    return ()=>{current=false;clearTimeout(timer)}
  },[draft])
  return result?.draft===draft ? result.view : undefined
}
