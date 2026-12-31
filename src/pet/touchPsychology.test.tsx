// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { stimulate, type LiveMind } from '../psychology/bridge'
import type { LiftInput } from '../appearance/pack'
import { useTouchPsychology } from './touchPsychology'
import { useWindowLines } from './lines'
import { pageEnvironment, RuntimeEnvironment } from '../runtime/environment'

vi.mock('../psychology/bridge',()=>({stimulate:vi.fn()}))
afterEach(()=>{cleanup();vi.clearAllMocks()})

const visual=defaults().pets[0]!
const mind:LiveMind={revision:3,enabled:true,events:['lift.shake.confirmed'],idleRate:1,
  idleMs:90_000,catalogRevision:2,tracking:false}
function pose(phase:LiftInput['phase'],round=1):LiftInput {
  return {round,phase,grip:{x:.5,y:.3},tilt:0}
}

it.each([true,false])('每轮确认一次提起和急晃，只在物理完成时把原握持凭据交给落地，轻放 %s',gentle=>{
  const postMessage=vi.fn()
  const env={...pageEnvironment,channel:()=>({postMessage,close:vi.fn()}) as unknown as BroadcastChannel}
  const {result,rerender}=renderHook(({input})=>{
    const touch=useTouchPsychology(visual,mind,input,true)
    const lines=useWindowLines(visual,true,false)
    return {touch,lines}
  },{initialProps:{input:pose('lift')},
    wrapper:({children})=><RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>})
  for(let i=0;i<20;i++){
    rerender({input:pose('shake')})
    rerender({input:pose('swing')})
  }
  const sessionId=result.current.touch.release(gentle)
  const facts=vi.mocked(stimulate).mock.calls
  expect(sessionId).toBe(facts[0]![2])
  expect(facts.map(([,kind])=>kind)).toEqual(['lift.start','lift.shake.confirmed',...(gentle?['lift.release.gentle']:[])])
  for(const fact of facts)expect(fact[3]?.sessionId).toBe(sessionId)
  expect(result.current.touch.release(gentle)).toBeUndefined()
  expect(postMessage.mock.calls.some(([m])=>m.scene==='land')).toBe(false)
  act(()=>result.current.lines.gesture(gentle?'land':'dizzy',0,true,undefined,sessionId))
  expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({scene:'land',member:0,sessionId}))
})

it('失捕、换装、撤权未交接，不接受新轮次中间的晃动',()=>{
  const {result,rerender}=renderHook(({enabled,input,revision}:{enabled:boolean;input?:LiftInput;revision:number})=>
    useTouchPsychology({...visual,revision},mind,input,enabled),{initialProps:{enabled:true,input:pose('lift') as LiftInput|undefined,revision:1}})
  rerender({enabled:true,input:undefined,revision:1})
  expect(result.current.release(false)).toBeUndefined()
  rerender({enabled:true,input:pose('lift',2),revision:1})
  rerender({enabled:true,input:pose('shake',2),revision:2})
  expect(result.current.release(true)).toBeUndefined()
  rerender({enabled:true,input:pose('lift',3),revision:2})
  rerender({enabled:false,input:pose('shake',3),revision:2})
  expect(result.current.release(false)).toBeUndefined()
  expect(vi.mocked(stimulate).mock.calls.map(([,kind])=>kind)).toEqual(['lift.start','lift.start','lift.start'])
})
