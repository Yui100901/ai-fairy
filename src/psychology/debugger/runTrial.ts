import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { emotionKeys, traitKeys, type Emotion, type Local, type PsychologyModule, type Traits, type Variant } from '../config'
import { needKeys, type EventKind, type Need } from '../protocol'
import type { MindState } from '../engine'
import type { Snapshot } from '../repository'
import type { Actor, Contrast, ReplayView, Scenario, Statistics, Step } from './timeline'

export const unavailable = '当前环境未连接 Rust 心理内核。请在桌面工作台运行试算。'
interface NeedReading {
  activity: 'awake' | 'sleep' | 'offline'
  perMinute: number
  edge: 'enter' | 'exit'
  threshold: number
  etaMs: number | null
  blocked: 'cooldown' | 'daily-limit' | null
}
export type Readout = Pick<MindState, 'traits'|'emotion'|'mood'|'needs'|'urgent'|'active'|'recent'|'at'|'origins'> & {
  needReadings?: Partial<Record<Need, NeedReading>>
}
export type Numeric = { [K in 'traits'|'emotion'|'mood'|'needs']?: Partial<Readout[K]> }

export function trialCopy(state: Readout): Numeric {
  // Rebuild the DTO instead of copying maps from a diagnostic response.
  function fields(key: keyof Numeric, names: readonly string[]) {
    const row = state[key] as Record<string, number>
    return Object.fromEntries(names.filter(k => Number.isFinite(row[k])).map(k => [k,row[k]]))
  }
  return {traits: fields('traits', traitKeys), emotion: fields('emotion', emotionKeys),
    mood: fields('mood', ['valence','arousal']), needs: fields('needs', needKeys)}
}

interface Candidate {
  intentId: string
  variant: Variant
  target: {actionId: Variant['actionId']; sourceId: string}
  baseWeight: number
  preference: number
  contributions: {field: string; score: number}[]
  utility: number
  conditional: number
  probability: number
}
export interface TrialResult {
  kind: EventKind
  trace: {
    traceId:string; before:number; after:number; reason:string
    rules:{id:string;result:string}[]
    effects:{id:string;field:string;delta:number;factors:{field:string;input?:number;factor:number}[]}[]
    changes:{key:Emotion;before:number;after:number;requested:number;applied:number;remaining:number;raw:number;clipped:number;source:number;limited:string}[]
  }
  decision?: {
    reason:string; chance:number; quiet:number; temperature:number; draw?:number; randomIndex:number
    candidates:Candidate[]; chosen?:Candidate
    excluded:{intentId:string;variant?:Variant;reason:string;remainingMs?:number}[]
  }
}
export type TrialStep = Step & {patch?:Numeric; trust?:number}
export interface Simulation {
  config:PsychologyModule
  local?:Local
  offsets?:Partial<Traits>
  script:Scenario
  until:number
  copy?:Numeric
  single?:boolean
  contrast?:Contrast
  batch?:{actor:Actor;total:1|100;continuous:boolean}
}
export interface SimulationResult {
  gesture?:{ms:number;stage:string;expires?:number;note:string}[]
  jobId:string
  base:Partial<Record<Actor,Numeric>>
  pages:{left:ReplayView;right?:ReplayView}[]
  revision:number
  difference?:number
  stats?:Statistics
}

export function simulationSettings(snapshot?:Snapshot) {
  if(!snapshot) return {}
  const {growth, traits, overrides, locked, idlePolicy} = snapshot.local
  return {local:{growth,traits,overrides,locked,idlePolicy},offsets:growth==='enabled'?snapshot.development?.offsets:undefined}
}

// A new seek supersedes its predecessor. The identifier also protects against
// stale replies when native cancellation races with completion.
export function useSimulation() {
  const current = useRef<string | undefined>(undefined)
  const [pending,setPending] = useState(false)
  const [error,setError] = useState('')
  const stop = useCallback(() => {
    const jobId = current.current
    current.current = undefined
    if (jobId) void invoke('cancel_psychology_simulation',{jobId}).catch(()=>{})
  },[])
  const cancel = useCallback(() => { stop(); setPending(false); setError('') },[stop])
  useEffect(() => stop,[stop])
  const simulate = useCallback((request:Simulation|{gesture:'slow'|'rapid'}, accept:(reply:SimulationResult)=>void) => {
    stop()
    const jobId = crypto.randomUUID()
    current.current = jobId
    setPending(true)
    setError('')
    void invoke<SimulationResult>('simulate_psychology',{jobId,request}).then(reply => {
      if (current.current !== jobId) return
      if (reply.jobId === jobId && reply.revision === ('gesture' in request ? 0 : request.config.revision)) accept(reply)
      else setError('试算修订不符，请重试。')
    }, reason => {
      if (current.current === jobId) setError(typeof reason==='string' ? reason : '试算失败，请检查配方或重试。')
    }).finally(() => {
      if (current.current === jobId) {
        current.current = undefined
        setPending(false)
      }
    })
  },[stop])
  return {simulate,cancel,pending,error}
}
