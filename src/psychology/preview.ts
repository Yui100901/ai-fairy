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
export function previewDraft({module,local,development}:Snapshot, seed?:number) {
  const offsets=local.growth==='enabled'?development?.offsets:undefined
  return invoke<Preview>('preview_psychology',{module,local,offsets,seed})
}
// Both editors show the same immutable draft. A single native resolution
// supplies both views. Randomization always uses its own explicit seed.
const previews = new WeakMap<Snapshot, Promise<Preview>>()
function sharedPreview(draft:Snapshot) {
  const existing=previews.get(draft)
  if(existing)return existing
  const pending=previewDraft(draft)
  previews.set(draft,pending)
  void pending.catch(()=>previews.delete(draft))
  return pending
}

export function usePreview(draft: Snapshot) {
  const [result,set]=useState<{draft:Snapshot;view?:Preview}>()
  useEffect(()=>{
    if(!isTauri() || !draft.module || draft.problem)return
    let current=true
    const timer=setTimeout(()=>{
      void sharedPreview(draft).then(view=>{if(current)set({draft,view})},()=>{if(current)set({draft})})
    },120)
    return ()=>{current=false;clearTimeout(timer)}
  },[draft])
  return result?.draft===draft ? result.view : undefined
}
