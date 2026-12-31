import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { PsychologyModule } from './config'
import type { Visual } from '../profiles/model'
import { initialState, memoryFor, type Recent, project, receive, receipt, sourceFor, type MindState, type MindEvent,
  type Activity, type EventKind, type Decision, type ReceiveOptions, type Trace } from './engine'
import { readPsychology, myPsychology, type Snapshot } from './repository'
import { resolvePsychology } from './resolve'

type Metrics=Record<string,number>
export interface NativeTrace {
  traceId:string; at:number; kind:EventKind; source:MindEvent['source']
  before:number; after:number; reason:string; stage:'event'|'decision'|'execution'|'settlement'
  metrics?:Metrics; rows?:{id:string;reason:string;metrics?:Metrics}[]
}
export interface MindSnapshot {
  now:number; revision:number; version:number; state:MindState|null; traces:NativeTrace[]
  transitions?: {at:number; activity:Activity}[]
}
export type LiveMind=NonNullable<ReturnType<typeof resolvePsychology>> & {
  now:number; state:MindState; snapshot:Snapshot
}
export async function readMindState(id:string):Promise<MindSnapshot> {
  return isTauri()?invoke('read_psychology_state',{id}):{now:0,revision:0,version:0,state:null,traces:[]}
}
export async function clearTraces(id:string) {
  if(isTauri()) await invoke('clear_psychology_traces',{id})
}
// Demand is integrated over the host's monotonic activity intervals. Reads
// have no side effects. A cancelled or expired nap can only earn its actual
// active time, with no additional lump sum on completion.
export function projectRuntime(runtime:MindSnapshot, module:PsychologyModule, id:string) {
  const {now,transitions=[]} = runtime
  let state = runtime.state ?? initialState(module,id,transitions[0]?.at ?? now,runtime.revision)
  let activity: Activity = transitions.length ? 'offline' : 'awake'
  const rest = module.needs?.rest
  function advance(to:number) {
    if (to <= state.at) return
    if (activity === 'awake' && rest?.enabled !== false && rest?.recoveryPerMinute) {
      const nap = state.history.find(row => row.status === 'playing' &&
        row.expires > state.at && rest.intents?.includes(row.intentId))
      if (nap) state = project(state,module,Math.min(to,nap.expires),'sleep')
    }
    state = project(state,module,to,activity)
  }
  for (const change of transitions) {
    if (change.at > now) break
    advance(change.at)
    activity = change.activity
  }
  advance(now)
  return state
}

export function reportActivity(visualRevision:number, revision:number, activity:Activity) {
  return invoke<void>('psychology_activity',{visualRevision,revision,activity}).catch(() => {})
}

export async function loadMind(visual:Visual):Promise<LiveMind|undefined> {
  if (!isTauri()) return
  try {
    const house=getCurrentWindow().label==='main'
    const snapshot=await (house?readPsychology(visual.id):myPsychology())
    const effective=resolvePsychology(snapshot)
    if(!effective) return
    const runtime=await (house?readMindState(visual.id):invoke<MindSnapshot>('my_psychology_state'))
    if(runtime.revision!==snapshot.revision || runtime.state && runtime.state.owner!==visual.id) return
    const {now}=runtime
    const state=projectRuntime(runtime,effective.module,visual.id)
    return {...effective,state:{...state,traits:effective.module.traits},snapshot,now}
  } catch { return }
}

// Serialize the original's local producer. The native CAS also protects the
// same original against a different window and invalidated visual revisions.
const inFlight=new Map<string,Promise<unknown>>()
function serialized<T>(id:string,fn:()=>Promise<T>):Promise<T> {
  const next=(inFlight.get(id)??Promise.resolve()).then(fn,fn)
  inFlight.set(id,next)
  function cleanup(){ if(inFlight.get(id)===next) inFlight.delete(id) }
  void next.then(cleanup,cleanup)
  return next
}

const code=(id:string)=>id.replace(/[^A-Za-z0-9:._-]/g,'-').slice(0,128) || 'unknown'
function stimulusTrace(event:MindEvent,trace:Trace,matches:ReturnType<typeof memoryFor>['matches']):NativeTrace {
  const rows:NonNullable<NativeTrace['rows']>=trace.rules.map(r=>({id:code(r.id),reason:r.result}))
  for(const {kind,remainingMs,contribution} of matches) rows.push({id:kind,reason:'recalled',metrics:{remainingMs,contribution}})
  for(const item of trace.effects) rows.push({id:code(item.id),reason:code(item.field),
    metrics:{delta:item.delta,...Object.fromEntries(item.factors.map(f=>[code(f.field),f.factor]))}})
  for(const change of trace.changes) rows.push({id:change.key,reason:'changed',metrics:{
    before:change.before,after:change.after,applied:change.applied,requested:change.requested,
  }})
  return {traceId:code(trace.traceId),at:event.at,kind:event.kind,source:event.source,
    before:trace.before,after:trace.after,stage:'event',reason:code(trace.reason),rows:rows.slice(0,64)}
}
async function diagnostic(visual:Visual,revision:number,trace:NativeTrace) {
  if(!isTauri()) return
  await invoke('trace_psychology',{id:visual.id,visualRevision:visual.revision,revision,trace}).catch(()=>{})
}

export function stimulate(visual:Visual,kind:EventKind,eventId:string,detail:Partial<MindEvent>={},options:ReceiveOptions & {experiences?:Recent[]}={}) {
  return serialized(visual.id,async():Promise<LiveMind|undefined>=>{
    const mind=await loadMind(visual)
    if(!mind) return
    const {now,state,snapshot,module}=mind
    const event:MindEvent={...detail,owner:visual.id,kind,eventId,phase:detail.phase??'instant',
      source:detail.source??sourceFor(kind),revision:snapshot.revision,at:now,expires:now+3000}
    const {memory,matches}=memoryFor(state,event.subject,{...module.relationship,
      enabled:!!event.subject && event.source==='social',persistent:options.experiences,
      rootId:event.rootId??event.eventId,unixNow:Date.now()})
    const next=receive(state,module,event,now,{...options,memory})
    const trace=snapshot.local.tracking?stimulusTrace(event,next.trace,matches):undefined
    if(next.state===state) {
      if(trace) await diagnostic(visual,snapshot.revision,trace)
      return
    }
    try {
      await invoke('commit_psychology_state',{id:visual.id,visualRevision:visual.revision,revision:snapshot.revision,
        expectedVersion:state.version,state:next.state,event,trace})
      if (next.trace.reason==='perceived') return {...mind,state:next.state}
    } catch { /* A stale event must not cause a second decision. */ }
  })
}

export function recordDecision(visual:Visual,ticket:Decision,kind:EventKind=ticket.kind) {
  const rows:NonNullable<NativeTrace['rows']>=ticket.candidates.map(c=>({
    id:code(c.intentId),reason:code(c.target.actionId),metrics:{
      base:c.baseWeight,bias:c.preference,utility:c.utility,conditional:c.conditional,probability:c.probability,
      chosen:Number(ticket.chosen===c),fallback:Number(c.target.actionId!==c.variant.actionId || c.target.sourceId!==c.variant.sourceId),
      ...Object.fromEntries(c.contributions.slice(0,20).map(f=>[code(f.field),f.score])),
    },
  }))
  for (const e of ticket.excluded) rows.push({id:code(e.intentId),reason:code(e.reason),metrics:{remainingMs:e.remainingMs??0}})
  return diagnostic(visual,ticket.revision,{traceId:code(ticket.traceId),at:ticket.at,kind,source:sourceFor(kind),
    before:ticket.version,after:ticket.version,reason:code(ticket.reason),stage:'decision',
    metrics:{chance:ticket.chance,quiet:ticket.quiet,temperature:ticket.temperature,...ticket.draw===undefined?{}:{draw:ticket.draw}},
    rows:rows.slice(0,64)})
}
export function acknowledge(visual:Visual,ticket:Decision,phase:'playing'|'completed'|'cancelled') {
  return serialized(visual.id,async()=>{
    const mind=await loadMind(visual)
    if(!mind) return false
    const {state,module,now,snapshot}=mind
    const next=receipt(state,module,ticket,now,phase)
    const trace:NativeTrace={traceId:code(ticket.traceId),at:now,kind:ticket.kind,source:sourceFor(ticket.kind),
      before:state.version,after:next.version,stage:'execution',reason:phase}
    if (next===state) {
      if(snapshot.local.tracking) await diagnostic(visual,ticket.revision,{...trace,reason:phase==='cancelled'?'cancelled':'stale'})
      return false
    }
    try {
      await invoke('commit_psychology_state',{id:visual.id,visualRevision:visual.revision,revision:snapshot.revision,
        expectedVersion:state.version,state:next,trace:snapshot.local.tracking?trace:undefined})
      return true
    } catch { return false }
  })
}
