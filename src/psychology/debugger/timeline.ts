import { builtinLibrary } from '../../appearance/builtinLibrary'
import type { PsychologyModule, Traits } from '../config'
import { eventKinds } from '../protocol'
import { suggest } from '../presets'
import feedback from '../../../schemas/psychology/slow-warmup-feedback.json'
import comfort from '../../../schemas/psychology/comfort.json'
import type { TrialResult, Readout } from './runTrial'

// A portable replay accepts only anonymous roles, enum events, and synthetic
// initial values. Version 2 records the move to the Rust engine.
export const simulatedActions = builtinLibrary.atoms.filter(atom =>
  atom.id.startsWith('core:') && atom.entries.includes('rule') &&
  (atom.requiredSlots ?? 1)===1 && (atom.capabilities ?? []).every(c=>c==='body'))
export const actors = ['A','B','C'] as const
export type Actor = typeof actors[number]
export const outcomes = ['complete','missing','busy','refuse','interrupt','work-takeover'] as const
export type Outcome = typeof outcomes[number]
export const simulationKinds = [...eventKinds, 'sim.handoff', 'sim.finish', 'sim.handled', 'sim.wait', 'sim.reminder', 'sim.costume'] as const
export interface Step {
  waitMs: number
  who: Actor
  peer: Actor
  kind: typeof simulationKinds[number]
  outcome: Outcome
  targeted?: boolean
}
export type ActorInput = {
  actions?: string[]
  comfort?: boolean
  courage?: number
  sensitivity?: number
  friendliness?: number
  fear?: number
  rest?: number
  arousal?: number
  trust?: Partial<Record<Actor, number>>
}
export interface Scenario {
  version: 2
  revision: number
  catalogRevision: number
  seed: number
  fixture?: 'slow-warmup-feedback'
  draw?: number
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
    development:[{id:'cooperation',on:'social.cooperation.completed',trait:'extraversion',
      minSessions:5,minDays:3,minPartners:2,step:1,limit:15,halfLifeMs:10*86_400_000}],
    social:defaults}
}

export const feedbackRecipe = feedback as PsychologyModule
export const examples = {
  handoff: '急晃后落地 · 慢热反馈',
  ball: '突然飞来纸团', poke: '连戳后摸头', relay: '第二棒取消',
  work: '工作抢占', comfort: '受惊后安慰', rest: '玩耍与休息', growth: '三天五场合作', blank: '空白时间轴',
}
export function scenario(which: keyof typeof examples): Scenario {
  const result: Scenario = {version:2, revision:1, catalogRevision:builtinLibrary.revision, seed:42, size:1, initial:{}, steps:[]}
  switch (which) {
    case 'handoff':
      result.fixture='slow-warmup-feedback'
      result.revision=feedbackRecipe.revision
      result.draw=.5
      result.steps=[step('lift.shake.confirmed'),step('sim.handoff',2000),step('sim.finish',1000),step('pet.idle',90_000)]
      break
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
      result.initial={B:{comfort:true,trust:{C:75}},C:{comfort:true,trust:{B:10}}}
      result.steps=[step('social.threat.started',0,'B','A'),step('social.retreat.completed',600,'B','A')]
      break
    case 'growth':
      result.size=3
      result.steps=[step('social.cooperation.completed'),step('social.cooperation.completed',60_000,'A','C'),
        step('social.cooperation.completed',86_400_000),step('social.cooperation.completed',60_000,'A','C'),
        step('social.cooperation.completed',86_400_000)]
      break
    case 'rest':
      result.steps=[step('pet.play'),step('pet.idle',25*60_000),step('pet.idle',60_000)]
      break
  }
  return result
}

export type Contrast = {field:'courage'|'trust'|'halfLifeMs'|'growth';value:number}
export interface Frame {
  at: number
  item: Step
  detail?: TrialResult
  status: string
  touch?: {count:number; locked:boolean; anger:number; mood?:string}
  observation?: {reason:string;program?:string}
  beforeTrust?: number
  afterTrust?: number
  growth?: Partial<Traits>
  experience?: Partial<Record<"cooperation"|"threat"|"habit",number>>
}
export interface ReplayView {
  at:number
  frame?: Frame
  cast: Partial<Record<Actor, {
    state:Readout
    trust: Partial<Record<Actor, number>>
    development: {day:number; sessions:number; habitCount:number; offsets:Partial<Traits>}
  }>>
}
export interface Statistics {
  counts: {total:number; eligible:number; quiet:number; selected:number; started:number; completed:number; interrupted:number}
  rows: [string,{expected:number;actual:number}][]
}

function integer(n:unknown,max:number):n is number {
  return typeof n==='number' && Number.isSafeInteger(n) && n>=0 && n<=max
}
function validStep(item:Step) {
  return item&&simulationKinds.includes(item.kind)&&actors.includes(item.who)&&actors.includes(item.peer)&&
    outcomes.includes(item.outcome)&&integer(item.waitMs,86_400_000)&&
    (item.targeted==null || item.targeted===false || item.targeted===true && item.kind==='touch.soothe.confirmed' && item.who!==item.peer)
}
export function parseScenario(raw:string): Scenario {
  if(raw.length>32768) throw Error('时间轴过长')
  const input=JSON.parse(raw) as Scenario
  if(input?.version!==2||input.catalogRevision!==builtinLibrary.revision||!integer(input.revision,2147483647)||!integer(input.seed,2147483647)||
    input.fixture!==undefined && input.fixture!=='slow-warmup-feedback' ||
    input.draw!==undefined && !(typeof input.draw==='number' && input.draw>=0 && input.draw<1) ||
    !integer(input.size,3)||!input.size||!Array.isArray(input.steps)||input.steps.length>64||
    !input.steps.every(item=>validStep(item)&&actors.indexOf(item.who)<input.size&&(!item.targeted || actors.indexOf(item.peer)<input.size))||!input.initial) throw Error('请检查时间轴版本、角色、数值和事件')
  const initial:Scenario['initial']={}
  for(const key of actors) {
    const row=input.initial[key]
    if(!row) continue
    const current:ActorInput={}
    if(row.actions!==undefined){
      const ids=row.actions
      if(!Array.isArray(ids)||ids.length>simulatedActions.length||new Set(ids).size!==ids.length||
        ids.some(id=>!simulatedActions.some(action=>action.id===id))) throw Error('无效模拟动作')
      current.actions=[...ids]
    }
    if(row.comfort!==undefined){
      if(typeof row.comfort!=='boolean') throw Error('无效原地安慰许可')
      current.comfort=row.comfort
    }
    for(const field of ['courage','sensitivity','friendliness','fear','arousal','rest'] as const){
      const value=row[field]
      if(value!==undefined) {
        if(!integer(value,100)) throw Error('无效角色数值')
        current[field]=value
      }
    }
    for(const peer of actors) {
      const trust=row.trust?.[peer]
      if(trust!==undefined) {
        if(!integer(trust,100)) throw Error('无效信任值')
        current.trust={...current.trust,[peer]:trust}
      }
    }
    initial[key]=current
  }
  return {version:2,catalogRevision:builtinLibrary.revision,revision:input.revision,size:input.size,seed:input.seed,initial,
    ...(input.fixture?{fixture:input.fixture}:{}),...(input.draw===undefined?{}:{draw:input.draw}),
    steps:input.steps.map(item=>({...step(item.kind,item.waitMs,item.who,item.peer,item.outcome),
      ...(item.targeted?{targeted:true}:{})}))}
}
export function exportScenario(input:Scenario){
  return JSON.stringify(parseScenario(JSON.stringify(input)),null,2)
}
