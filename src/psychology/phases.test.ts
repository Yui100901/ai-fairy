import { afterEach, expect, it, vi } from 'vitest'
import { chatEdges } from '../panels/chat/phaseEvents'
import { defaults } from '../profiles/model'
import { reportPhase } from './phases'
import { stimulate, type Plan } from './bridge'
import { selectCue, withCue } from '../work/visual'
import { workPoses } from '../work/model'

vi.mock('./bridge',()=>({stimulate:vi.fn()}))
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

it('固定身体表现保留工作原有状态',()=>{
  for(const phase of ['waiting','failed'] as const) {
    const necessary = workPoses[`work-${phase}`]
    expect(withCue(necessary,selectCue(phase,0,undefined,{[phase]:'happy'})).message).toBe(necessary.message)
  }
})

it('未占用的持续工作姿势可从心理意图选择，等待确认及已有映射继续让位', async()=>{
  const pet = defaults().pets[0]!
  vi.mocked(stimulate).mockResolvedValue({kind:'work.running',reason:'selected',version:1,revision:1,catalogRevision:1,chosen:{intentId:'pose',variant:{sourceId:'builtin',actionId:'core:thinking',weight:1,allowFallback:false},target:{sourceId:'builtin',actionId:'core:thinking'}}} satisfies Plan)
  expect(await reportPhase(pet,'work.running','work-10-1',true)).toBe('thinking')
  expect(await reportPhase(pet,'work.running','work-11-1',false)).toBeUndefined()
  expect(await reportPhase(pet,'work.waiting','work-11-2',true)).toBeUndefined()
  expect(await reportPhase(pet,'chat.thinking','')).toBeUndefined()
  expect(vi.mocked(stimulate).mock.calls.map(row=>row[2])).toEqual(['work-10-1','work-11-1','work-11-2'])
  expect(vi.mocked(stimulate).mock.calls.map(row=>row[3])).toEqual([
    {bodyOccupied:false},{bodyOccupied:true},{bodyOccupied:true},
  ])
})
