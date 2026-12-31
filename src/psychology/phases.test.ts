import { afterEach, expect, it, vi } from 'vitest'
import { chatEdges } from '../panels/chat/phaseEvents'
import { defaults } from '../profiles/model'
import { initialState, receive } from './engine'
import { reportPhase } from './phases'
import { builtinPresets } from './presets'
import { recordDecision, stimulate } from './live'
import { resolvePsychology } from './resolve'
import { selectCue, withCue } from '../work/visual'
import { workPoses } from '../work/model'

vi.mock('./live',()=>({recordDecision:vi.fn(),stimulate:vi.fn()}))
afterEach(()=>vi.clearAllMocks())

it('对话按轮去重，隐藏时消费阶段，试演不报告正文和请求号',()=>{
  const edges = chatEdges()
  expect(edges('request-A','thinking',false,true)).toEqual(['chat.thinking'])
  for(let i=0;i<20;i++) expect(edges('request-A','thinking',false,true)).toEqual([])
  expect(edges('request-A','done',false,true)).toEqual(['chat.replied'])
  expect(edges('request-A','done',true,true)).toEqual(['chat.speaking'])
  expect(edges('request-A','done',false,true)).toEqual(['chat.ended'])
  expect(edges('private-B','thinking',false,false)).toEqual([])
  expect(edges('private-B','failed',false,false)).toEqual([])
  expect(edges('private-B','failed',false,true)).toEqual([])
})

it('真实失败按性格评估，固定身体表现保留工作原有状态',()=>{
  const module = builtinPresets[0]!.module
  const compare = (sensitivity:number) => receive(initialState({...module,traits:{sensitivity}},'a'),module,{
    owner:'a',source:'work',kind:'work.failed',phase:'instant',eventId:'e',at:1,expires:100,
  },1).state.emotion.sadness
  expect(compare(90)).toBeGreaterThan(compare(10))
  for(const phase of ['waiting','failed'] as const) {
    const necessary = workPoses[`work-${phase}`]
    expect(withCue(necessary,selectCue(phase,0,undefined,{[phase]:'happy'})).message).toBe(necessary.message)
  }
})

it('未占用的持续工作姿势可从心理意图选择，等待确认及已有映射继续让位', async()=>{
  const pet = defaults().pets[0]!
  const module = structuredClone(builtinPresets[0]!.module)
  module.behavior={chance:1}
  module.intents=[{id:'see',on:'work.running',expression:'watch',weight:1}]
  const snapshot = {enabled:true,module,revision:1,local:{tracking:true}}
  vi.mocked(stimulate).mockResolvedValue({...resolvePsychology(snapshot)!,state:initialState(module,pet.id),snapshot,now:0})
  expect(await reportPhase(pet,'work.running',true)).toBe('thinking')
  expect(await reportPhase(pet,'work.running',false)).toBeUndefined()
  expect(await reportPhase(pet,'work.waiting',true)).toBeUndefined()
  expect(vi.mocked(recordDecision).mock.calls.map(row=>row[1].reason)).toEqual(['selected','occupied'])
})
