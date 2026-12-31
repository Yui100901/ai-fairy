import { builtinSnapshot } from '../../appearance/catalog'
import { permitted } from '../../runtime/single'
import { touchMemory } from '../../pet/touchMood'
import { touchSettings } from '../../pet/touchPsychology'
import type { PsychologyModule } from '../config'
import {
  activeFeelings, clamp, decide, eventKinds, initialState, memoryFor, observeCue, project, receipt, receive, sourceFor,
  type MindState, type Observation,
} from '../engine'
import { suggest } from '../presets'
import type { Snapshot } from '../repository'
import comfort from '../../../schemas/psychology/comfort.json'
import { trialCopy, trialDraw, type TrialResult } from './runTrial'

// Synthetic roles and enums only; no pet identifiers, names, service bindings,
// input text or event snapshots are accepted in a portable replay.
const catalog=builtinSnapshot({entry:'rule',slots:1})
const available=new Set(catalog.items.filter(item=>permitted(item,'rule')).map(item=>item.actionId))
const resolveBuiltin=(v:import('../config').Variant)=>v.sourceId==='builtin' && available.has(v.actionId)?v:undefined
export const actors = ['A','B','C'] as const
export type Actor = typeof actors[number]
export const outcomes = ['complete','missing','busy','refuse','interrupt','work-takeover'] as const
export type Outcome = typeof outcomes[number]
export const simulationKinds = [...eventKinds, 'sim.wait', 'sim.reminder', 'sim.costume'] as const
export interface Step {
  waitMs: number
  who: Actor
  peer: Actor
  kind: typeof simulationKinds[number]
  outcome: Outcome
}
export type ActorInput = {
  courage?: number
  sensitivity?: number
  friendliness?: number
  fear?: number
  rest?: number
  arousal?: number
  trust?: Partial<Record<Actor, number>>
}
export interface Scenario {
  version: 1
  revision: number
  catalogRevision: number
  seed: number
  size: number
  initial: Partial<Record<Actor, ActorInput>>
  steps: Step[]
}
export const step = (kind: Step['kind'], waitMs=0, who: Actor='A', peer: Actor='B', outcome: Outcome='complete'): Step =>
  ({kind, waitMs, who, peer, outcome})

export function sampleRecipe(): PsychologyModule {
  const value = suggest().module
  const defaults = (comfort as PsychologyModule).social
  return {...value, traits:{...value.traits, courage:20, sensitivity:80, friendliness:80},
    behavior:{chance:1, patience:7, anger:.85, cling:.35, comfort:1},
    needs:{rest:{initial:20, perMinute:2, recovery:40, intents:['rest']}},
    social:defaults}
}

export const examples = {
  ball: '突然飞来纸团', poke: '连戳后摸头', relay: '第二棒取消',
  work: '工作抢占', comfort: '受惊后安慰', rest: '玩耍与休息', blank: '空白时间轴',
}
export function scenario(which: keyof typeof examples): Scenario {
  const result: Scenario = {version:1, revision:1, catalogRevision:catalog.revision, seed:42, size:1, initial:{}, steps:[]}
  switch (which) {
    case 'ball':
      result.size=2
      result.steps=[step('social.ball.near'),step('pet.idle',100),step('pet.idle',30_000)]
      break
    case 'poke':
      result.steps=[...Array.from({length:7},()=>step('touch.poke.confirmed',500)),step('touch.soothe.confirmed',500)]
      break
    case 'work':
      result.steps=[step('pet.idle',0,'A','B','work-takeover'),step('work.started'),step('work.completed',6000)]
      break
    case 'relay':
      result.size=3
      result.steps=[step('social.relay.completed',0,'B','A'),step('social.relay.completed',800,'C','B','interrupt')]
      break
    case 'comfort':
      result.size=3
      result.initial={B:{trust:{C:75}},C:{trust:{B:10}}}
      result.steps=[step('social.threat.started',0,'B','A'),step('social.retreat.completed',600,'B','A')]
      break
    case 'rest':
      result.steps=[step('pet.play'),step('pet.idle',25*60_000),step('pet.idle',60_000)]
      break
  }
  return result
}

export type Contrast = {field:'courage'|'trust'|'halfLifeMs';value:number}
export interface Frame {
  at: number
  item: Step
  detail?: TrialResult
  status: string
  touch?: {count:number; locked:boolean; anger:number; mood?:string}
  observation?: Observation
  beforeTrust?: number
  afterTrust?: number
  experience?: ReturnType<typeof memoryFor>
}
export interface ReplayOptions {
  until?: number
  copy?: MindState
  contrast?: Contrast
  snapshot?: Pick<Snapshot,'module'|'local'>
}
export function replay(config: PsychologyModule, input: Scenario, options: ReplayOptions={}) {
  if (input.version !== 1 || input.revision !== config.revision || input.catalogRevision!==catalog.revision) throw Error('版本不匹配，请重新载入配方')
  const contrast=options.contrast
  const recipe: PsychologyModule = contrast?.field === 'halfLifeMs' ? {...config,
    response:{...config.response, fear:{...config.response?.fear,halfLifeMs:contrast.value}}} : config
  const streams = new Map<string,number>()
  function draw(key: Actor, phase:string) {
    const id=key+phase
    const index=streams.get(id) ?? 0
    streams.set(id,index+1)
    return trialDraw(input.seed,index,actors.indexOf(key)*2+Number(phase==='touch'))
  }
  function spawn(key: Actor) {
    const original=initialState(recipe,key)
    const base=key==='A' && options.copy ? {...trialCopy(options.copy,recipe),owner:key} : original
    const start=input.initial[key]
    const state:MindState = {
      ...base, traits:{...base.traits,
        courage:contrast?.field==='courage'?contrast.value:start?.courage??base.traits.courage,
        sensitivity:start?.sensitivity??base.traits.sensitivity, friendliness:start?.friendliness??base.traits.friendliness},
      emotion:{...base.emotion, fear:start?.fear??base.emotion.fear},
      mood:{...base.mood, arousal:start?.arousal??base.mood.arousal},
      needs:start?.rest!==undefined&&recipe.needs?.rest ? {...base.needs,rest:start.rest} : base.needs,
    }
    state.active=activeFeelings(recipe,state)
    return {state,trust:{...start?.trust},touch:touchMemory(()=>draw(key,'touch'))}
  }
  const cast = Object.fromEntries(actors.slice(0,input.size).map(key=>[key,spawn(key)])) as Partial<Record<Actor,ReturnType<typeof spawn>>>
  const frames:Frame[]=[]
  let at=0
  for (const [i,item] of input.steps.slice(0,options.until??input.steps.length).entries()) {
    const {who,peer,kind,outcome}=item
    const self=cast[who],other=cast[peer]
    at+=item.waitMs
    if(!self) throw Error('角色数量不足')
    for(const person of Object.values(cast)) person.state=project(person.state,recipe,at)
    const frame:Frame={at,item,status:'waiting'}
    frames.push(frame)
    if(kind==='sim.wait') continue
    if(kind==='sim.costume') {
      self.touch.clear()
      self.state={...self.state,version:self.state.version+1,
        history:self.state.history.map(h=>h.status==='playing'?{...h,status:'cancelled'}:h)}
      frame.status='costume'
      continue
    }
    if(kind==='sim.reminder') {frame.status='mandatory';continue}
    const social=kind.startsWith('social.')
    const confirmed=social&&kind.endsWith('.completed')
    if(social && (!other || peer===who)) {frame.status='role';continue}
    if(outcome==='refuse' || confirmed&&outcome!=='complete') {frame.status=outcome;continue}
    const trust = contrast?.field==='trust' ? contrast.value : self.trust[peer]
    frame.beforeTrust=social?trust:undefined
    const memory=memoryFor(self.state, social?peer:undefined,{enabled:true,...recipe.relationship})
    frame.experience=memory
    const id='trial-'+(i+1)
    const context={memory:memory.memory, relationship:social?{trust}:undefined}
    const mind={state:self.state,module:recipe,snapshot:options.snapshot}
    let sessionId:string|undefined
    let intensity:number|undefined
    if(kind==='touch.poke.confirmed'||kind==='touch.soothe.confirmed') {
      const round=self.touch.feed(at,kind==='touch.poke.confirmed'?'poke':'comfort','calm',mind)
      if(!round) {frame.status='inactive';continue}
      frame.touch={count:round.count,locked:!!round.locked,anger:touchSettings(mind,round.quick).anger,mood:round.mood}
      sessionId='round-'+round.round
      intensity=Math.min(100,round.quick*12)
    }
    const result=receive(self.state,recipe,{owner:who,kind,phase:'instant',at,expires:at+3000,
      source:sourceFor(kind),eventId:id,subject:social?peer:undefined,sessionId},at,{...context,intensity})
    self.state=result.state
    const eligible=result.trace.reason==='perceived'
    const d=decide(self.state,recipe,kind,{...context,intensity,traceId:id,random:()=>draw(who,'intent'),
      randomIndex:streams.get(who+'intent')??0,
      catalogRevision:catalog.revision,resolve:outcome==='missing'?()=>undefined:resolveBuiltin,blocked:!eligible?result.trace.reason:outcome==='busy'?'busy':undefined})
    frame.detail={...result,decision:d,kind}
    frame.status=d.reason
    if(d.chosen) {
      self.state=receipt(self.state,recipe,d,at,'playing')
      const interrupted=outcome==='interrupt'||outcome==='work-takeover'
      self.state=receipt(self.state,recipe,d,at,interrupted?'cancelled':'completed')
      frame.status=interrupted?outcome:'completed'
    }
    if(confirmed && eligible && other) {
      frame.status='completed'
      if(kind!=='social.retreat.completed') {
        frame.afterTrust=self.trust[peer]=clamp((trust??0)+(recipe.relationship?.trustReceived??2))
        other.trust[who]=clamp((other.trust[who]??0)+(recipe.relationship?.trustGiven??1))
      }
      const helper=actors.find(key=>key!==who&&key!==peer)
      const observer=helper&&cast[helper]
      const rule=recipe.social?.find(row=>row.on===kind)
      if(helper&&observer&&rule) {
        frame.observation=observeCue(rule,{actor:peer,guest:who,kind,at,intensity:50,confirmed:true,hops:0,rootId:id},{
          now:at,helper,helperTraits:observer.state.traits,guestTraits:self.state.traits,
          trustToHelper:contrast?.field==='trust'?contrast.value:self.trust[helper],
          sameScreen:true,near:true,visible:true,permitted:true,eligible:true,programReady:true,
        })
      }
    }
  }
  return {cast,frames,at,recipe}
}

export function batch(config:PsychologyModule, initial:MindState, seed:number, continuous:boolean, trials=100) {
  let current=initial
  const counts={total:trials,eligible:0,quiet:0,selected:0,started:0,completed:0,interrupted:0}
  const rows=new Map<string,{expected:number; actual:number}>()
  for(let i=0;i<trials;i++){
    const base=continuous?current:initial
    const at=base.at+(continuous?60_000:0)
    const eventId='batch-'+i
    current=receive(base,config,{owner:base.owner,source:'clock',eventId,kind:'pet.idle',phase:'instant',at,expires:at+3000},at).state
    const ticket=decide(current,config,'pet.idle',{catalogRevision:catalog.revision,resolve:resolveBuiltin,random:()=>trialDraw(seed,i),traceId:eventId})
    if(ticket.candidates.length) counts.eligible++
    for(const candidate of ticket.candidates) {
      const stats=rows.get(candidate.intentId)??{expected:0,actual:0}
      stats.expected+=candidate.probability/trials
      if(candidate===ticket.chosen) stats.actual++
      rows.set(candidate.intentId,stats)
    }
    if(!ticket.chosen) {counts.quiet++;continue}
    counts.selected++
    const start=receipt(current,config,ticket,at,'playing')
    if(start===current) continue
    counts.started++
    current=receipt(start,config,ticket,at,'completed')
    if(current!==start) counts.completed++
  }
  return {counts,rows:[...rows]}
}

export function firstDifference(left:Frame[],right:Frame[]){
  return left.findIndex((frame,index)=>{
    const other=right[index]
    if(!other||frame.status!==other.status||frame.afterTrust!==other.afterTrust||
        frame.observation?.reason!==other.observation?.reason) return true
    return JSON.stringify([frame.detail?.state.emotion,frame.detail?.decision.candidates,frame.touch])!==
      JSON.stringify([other.detail?.state.emotion,other.detail?.decision.candidates,other.touch])
  })
}

function integer(n:unknown,max:number):n is number {
  return typeof n==='number' && Number.isSafeInteger(n) && n>=0 && n<=max
}
function validStep(item:Step) {
  return item&&simulationKinds.includes(item.kind)&&actors.includes(item.who)&&actors.includes(item.peer)&&
    outcomes.includes(item.outcome)&&integer(item.waitMs,86_400_000)
}
export function parseScenario(raw:string): Scenario {
  if(raw.length>32768) throw Error('时间轴过长')
  const input=JSON.parse(raw) as Scenario
  if(input?.version!==1||input.catalogRevision!==catalog.revision||!integer(input.revision,2147483647)||!integer(input.seed,2147483647)||
    !integer(input.size,3)||!input.size||!Array.isArray(input.steps)||input.steps.length>64||
    !input.steps.every(item=>validStep(item)&&actors.indexOf(item.who)<input.size)||!input.initial) throw Error('请检查时间轴版本、角色、数值和事件')
  const initial:Scenario['initial']={}
  for(const key of actors) {
    const row=input.initial[key]
    if(!row) continue
    const current:ActorInput={}
    for(const field of ['courage','sensitivity','friendliness','fear','arousal','rest'] as const){
      const value=row[field]
      if(value!==undefined && integer(value,100)) current[field]=value
    }
    for(const peer of actors) {
      const trust=row.trust?.[peer]
      if(integer(trust,100)) current.trust={...current.trust,[peer]:trust}
    }
    initial[key]=current
  }
  return {version:1,catalogRevision:catalog.revision,revision:input.revision,size:input.size,seed:input.seed,initial,
    steps:input.steps.map(item=>step(item.kind,item.waitMs,item.who,item.peer,item.outcome))}
}
export function exportScenario(input:Scenario){
  return JSON.stringify(parseScenario(JSON.stringify(input)),null,2)
}
