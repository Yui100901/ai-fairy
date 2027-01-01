import { invoke, isTauri } from '@tauri-apps/api/core'
import type { ActionId } from '../appearance/actionProtocol'
import type { Visual } from '../profiles/model'
import type { Line } from '../studio/model'
import type { FrozenVoice } from '../voice/expression'
import type { Emotion, Variant } from './config'
import type { Activity, EventKind, MindEvent, MindState } from './engine'

type Metrics=Record<string,number>
export interface TraceResource {
  sourceId:string; actionId:string; roles?:('initiator'|'responder'|'observer'|'relay')[]
}
interface TraceRow {
  id:string; reason:string; metrics?:Metrics
  requested?:TraceResource; actual?:TraceResource
  terms?:{field:string; score:number; blocked?:string}[]
}
export interface NativeTrace {
  traceId:string; at:number; kind:EventKind; source:MindEvent['source']
  before:number; after:number; reason:string; stage:'event'|'decision'|'execution'|'settlement'
  metrics?:Metrics; rows?:TraceRow[]
}
export interface MindSnapshot {
  now:number; revision:number; version:number; state:MindState|null; traces:NativeTrace[]
  cursor?:number
}
export interface LiveMind {
  revision:number; enabled:boolean; events:EventKind[]; idleRate:number; idleMs:number
  tracking:boolean; catalogRevision:number
}
export type PartGesture = 'tap' | 'double' | 'hold' | 'stroke' | 'tickle' | 'repeat' | 'grip' | 'release' | 'prop'
export interface PartResponse {
  ruleId: string
  partId: string
  gesture: PartGesture
  action?: string
  emotion?: Emotion
  inline?: boolean
  blocked?: boolean
}
export interface FactDetails {
  partId?: string
  gesture?: PartGesture
  sessionId?:string; watchId?:number; bodyOccupied?:boolean; scene?:string; member?:number; awake?:string
  stage?:string; mapped?:boolean; hotspot?:string; specific?:boolean
  phase?:MindEvent['phase']; rootId?:string
}
export interface Plan {
  decisionId?:string; kind:EventKind; revision:number; version:number; catalogRevision:number
  reason:string; chosen?:{intentId:string; variant:Variant; target:{sourceId:string;actionId:ActionId}}
  voice?:FrozenVoice
  single?:{
    textOnly?: boolean
    stillCaption?: boolean
    part?: PartResponse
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
const generations=new Map<string,{visual:number;revision:number;catalogRevision:number;tracking:boolean}>()
export async function loadMind(visual:Visual,refreshing=false):Promise<LiveMind|undefined> {
  if (!isTauri()) return
  const {id,revision:visualRevision}=visual
  // During refresh keep the confirmed revisions available for this exact
  // opening. Rust still checks both stamps on every fact and receipt.
  const previous=refreshing ? generations.get(id) : undefined
  const generation=previous?.visual===visualRevision ? {...previous}
    : {visual:visualRevision,revision:-1,catalogRevision:-1,tracking:false}
  generations.set(id,generation)
  try {
    const live=await invoke<LiveMind>('open_psychology',{id,visualRevision})
    if(generations.get(id)!==generation)return
    generation.revision=live.revision
    generation.catalogRevision=live.catalogRevision
    generation.tracking=live.tracking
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
const voiceReasons = new Set([
  'voice-audio','voice-system','voice-openai','voice-http','voice-script','voice-no-line',
  'voice-muted','voice-busy','voice-expired','voice-cancelled','voice-failed',
  'voice-unconfirmed','voice-unavailable',
])
const voiceMetrics = ['speed','pitch','emotion','instructions','adjusted','fallback','needsGrant','fixed','unsupported']

export async function acknowledge(visual:Visual,plan:Plan,stage:'playing'|'completed'|'cancelled'):Promise<boolean> {
  if(!plan.decisionId || !isTauri())return false
  const {id,revision:visualRevision}=visual
  const {decisionId,revision,catalogRevision}=plan
  const target=plan.chosen?.target
  const send=(stage:string,voice?:{reason:string;metrics:Metrics})=>{
    const actual=!voice && target?{sourceId:target.sourceId,actionId:target.actionId}:undefined
    return invoke<boolean>('acknowledge_psychology',{id,visualRevision,revision,catalogRevision,decisionId,stage,actual,voice})
      .catch(()=>false)
  }
  const accepted=await send(stage)
  if(accepted && stage==='playing' && plan.voice && generations.get(id)?.tracking) {
    // A synchronous interruption can follow source selection. Keep those
    // observations ordered without ever delaying playback or settlement.
    let delivery:Promise<unknown>=Promise.resolve()
    plan.voice.report=(reason,values={})=>{
      if(!voiceReasons.has(reason))return
      const metrics:Metrics={}
      for(const key of voiceMetrics) {
        const value=values[key]
        const max=key==='fixed'||key==='unsupported'?3:1
        if(value!==undefined && Number.isInteger(value) && value>=0 && value<=max)metrics[key]=value
      }
      delivery=delivery.then(()=>send('voice',{reason,metrics}))
    }
  }
  return accepted
}
