import { invoke, isTauri } from '@tauri-apps/api/core'
import type { ActionId } from '../appearance/actionProtocol'
import type { Visual } from '../profiles/model'
import type { Line } from '../studio/model'
import type { FrozenVoice } from '../voice/expression'
import type { Variant } from './config'
import type { Activity, EventKind, MindEvent, MindState } from './engine'

type Metrics=Record<string,number>
export interface NativeTrace {
  traceId:string; at:number; kind:EventKind; source:MindEvent['source']
  before:number; after:number; reason:string; stage:'event'|'decision'|'execution'|'settlement'
  metrics?:Metrics; rows?:{id:string;reason:string;metrics?:Metrics}[]
}
export interface MindSnapshot {
  now:number; revision:number; version:number; state:MindState|null; traces:NativeTrace[]
  cursor?:number
}
export interface LiveMind {
  revision:number; enabled:boolean; events:EventKind[]; idleRate:number; idleMs:number
  tracking:boolean; catalogRevision:number
}
export interface FactDetails {
  sessionId?:string; watchId?:number; bodyOccupied?:boolean; scene?:string; member?:number; awake?:string
  stage?:string; mapped?:boolean; hotspot?:string; specific?:boolean
  phase?:MindEvent['phase']; rootId?:string
}
export interface Plan {
  decisionId?:string; kind:EventKind; revision:number; version:number; catalogRevision:number
  reason:string; chosen?:{intentId:string; variant:Variant; target:{sourceId:string;actionId:ActionId}}
  voice?:FrozenVoice
  single?:{
    touch?:{round:number;count:number;quick:number;mood?:string;remainingMs:number;announce:boolean}
    avoid?:boolean; watch?:{requestMs:number;sulkMs:number}; line?:Line; libraryId?:string
    action?:string; member?:number; soothed?:boolean; shortcut?:{id:string;durationMs:number}
  }
}
export async function readMindState(id:string,before?:number):Promise<MindSnapshot> {
  return isTauri()?invoke('read_psychology_state',{id,before}):{now:0,revision:0,version:0,state:null,traces:[]}
}
export async function clearTraces(id:string) {
  if(isTauri()) await invoke('clear_psychology_traces',{id})
}
export function reportActivity(visualRevision:number, revision:number, activity:Activity) {
  if (isTauri()) return invoke<void>('psychology_activity',{visualRevision,revision,activity}).catch(() => {})
}

// Only cache the subscription generation. A rejected fact is never retried:
// a reloaded pet must not get an extra opportunity for the same gesture.
const generations=new Map<string,{visual:number;revision:number;catalogRevision:number}>()
export async function loadMind(visual:Visual):Promise<LiveMind|undefined> {
  if (!isTauri()) return
  const {id,revision:visualRevision}=visual
  const generation={visual:visualRevision,revision:-1,catalogRevision:-1}
  generations.set(id,generation)
  try {
    const live=await invoke<LiveMind>('open_psychology',{id,visualRevision})
    if(generations.get(id)!==generation)return
    generation.revision=live.revision
    generation.catalogRevision=live.catalogRevision
    return live
  } catch { if(generations.get(id)===generation)generations.delete(id) }
}

export async function stimulate(visual:Visual,kind:EventKind,eventId:string,detail:FactDetails={}):Promise<Plan|undefined> {
  const {id,revision:visualRevision}=visual
  const current=generations.get(id)
  if(!current || current.visual!==visualRevision || current.revision<0 || !isTauri())return
  const {revision,catalogRevision}=current
  try {
    return await invoke<Plan>('report_psychology_fact',{id,visualRevision,revision,catalogRevision,kind,eventId,detail})
  } catch { /* Stale openings and duplicate facts have no presentation. */ }
}
export async function acknowledge(visual:Visual,plan:Plan,stage:'playing'|'completed'|'cancelled'):Promise<boolean> {
  if(!plan.decisionId || !isTauri())return false
  const {id,revision:visualRevision}=visual
  const {decisionId,revision,catalogRevision}=plan
  const target=plan.chosen?.target
  const actual=target?{sourceId:target.sourceId,actionId:target.actionId}:undefined
  return invoke<boolean>('acknowledge_psychology',{id,visualRevision,revision,catalogRevision,decisionId,stage,actual})
    .catch(()=>false)
}
