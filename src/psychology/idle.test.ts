import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults, type Group } from '../profiles/model'
import { scheduler, type Playback } from '../runtime/presenter'
import type { IdleRecipe } from '../runtime/scenePlan'
import { acknowledge, stimulate, type Plan } from './bridge'

vi.mock('./bridge', () => ({stimulate:vi.fn(),acknowledge:vi.fn()}))
const profile = defaults().pets[0]!
function frozen(member = 0):Plan {
  const target={sourceId:'builtin',actionId:'core:happy' as const}
  return {revision:1,version:1,kind:'pet.idle',catalogRevision:4,decisionId:'ticket-'+member,reason:'selected',
    chosen:{intentId:'play',variant:{...target,weight:1,allowFallback:false},target},single:{member}}
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(stimulate).mockImplementation(async(_pet,kind)=>kind==='pet.idle' ? frozen():undefined)
  vi.mocked(acknowledge).mockResolvedValue(true)
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
})

function testHouse(idleMs = 90_000, group?: Group) {
  const bus = {postMessage:vi.fn(),close:vi.fn(),onmessage:undefined} as unknown as BroadcastChannel
  const random = vi.fn(() => .1)
  const host = scheduler({now:Date.now, random,
    delay:(fn,n) => setTimeout(fn,n) as unknown as number,cancel:clearTimeout,
    visible:()=>true,watch:()=>()=>{},channel:()=>bus},vi.fn())
  const close = host.connect()
  const playback: Playback = {busy:false,muted:false,voiceRevision:0,speech:{phase:'idle',line:vi.fn(),stopLine:vi.fn()}}
  const pet = {...profile,group}
  const mind: IdleRecipe = {revision:1,catalogRevision:4,idleMs}
  function update(options: Partial<Playback> = {}, recipe = mind) {
    host.configure({...playback,...options},[{pet,mind:recipe,open:true,blocked:false,libraryId:options.api && 'lib-scene'}])
  }
  function paint() {
    const latest = vi.mocked(bus.postMessage).mock.calls.at(-1)?.[0]
    bus.onmessage?.({data:{type:'painted',round:latest.round,action:latest.action}} as MessageEvent)
  }
  update()
  const opportunities=()=>vi.mocked(stimulate).mock.calls.filter(([,kind])=>kind==='pet.idle')
  return {bus,random,update,paint,close,mind,playback,opportunities}
}
const stages=()=>vi.mocked(acknowledge).mock.calls.map(call=>call[2])

it.each([60_000,120_000,0])('按原生唤醒间隔 %i 等待，不作第二次换算或抽签',async ms=>{
  const {opportunities,close,random}=testHouse(ms)
  await vi.advanceTimersByTimeAsync(ms ? ms-1 : 240_000)
  expect(opportunities()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(opportunities()).toHaveLength(ms ? 1:0)
  expect(random).not.toHaveBeenCalled()
  close()
})

it('自由分身使用同一原生票据，只在绘制后提交一次起播与完成',async()=>{
  const {bus,close,paint,opportunities}=testHouse(60_000,{mode:'free',copies:[1,1]})
  await vi.advanceTimersByTimeAsync(60_000)
  expect(opportunities()).toHaveLength(1)
  expect(bus.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({type:'show',confirm:true,member:0}))
  expect(stages()).toEqual([])
  paint()
  paint()
  await vi.advanceTimersByTimeAsync(1200)
  expect(stages()).toEqual(['playing','completed'])
  vi.mocked(stimulate).mockResolvedValueOnce(frozen(2))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(bus.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({type:'show',member:2}))
  close()
  expect(stages()).toEqual(['playing','completed','cancelled'])
})

it('抢占、无绘制和配置过期都不能写入成功回执',async()=>{
  const {update,close,paint,mind,opportunities}=testHouse(120_000)
  await vi.advanceTimersByTimeAsync(120_000)
  update({busy:true})
  paint()
  expect(stages()).toEqual(['cancelled'])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(opportunities()).toHaveLength(1)
  update()
  await vi.advanceTimersByTimeAsync(121_300)
  expect(stages()).toEqual(['cancelled','cancelled'])
  update({},{...mind,revision:2})
  await vi.advanceTimersByTimeAsync(120_000)
  expect(stages()).toEqual(['cancelled','cancelled','cancelled'])
  close()
})

it('安静后不回退，不重试，不加载未选台词',async()=>{
  const {bus,close,opportunities}=testHouse()
  vi.mocked(stimulate).mockResolvedValue(undefined)
  await vi.advanceTimersByTimeAsync(179_999)
  expect(opportunities()).toHaveLength(1)
  expect(bus.postMessage).toHaveBeenCalledExactlyOnceWith({type:'ready'})
  close()
})

it.each([true,false])('等待真实绘制与有效回执后才开始一次冻结的表达，回执通过 %s',async ok=>{
  const {update,paint,close,playback,bus}=testHouse()
  const plan=frozen()
  plan.voice={mode:'fixed',style:'bright',speed:1.12}
  plan.single={libraryId:'lib-scene',line:{id:'happy-bright',scene:'idle',priority:0,weight:1,cooldown:0,text:'早安',voice:'tts'}}
  vi.mocked(stimulate).mockResolvedValue(plan)
  vi.mocked(acknowledge).mockResolvedValueOnce(ok)
  const api={readAudio:vi.fn(),loadBook:vi.fn()}
  update({api})
  await vi.advanceTimersByTimeAsync(90_001)
  expect(api.loadBook).not.toHaveBeenCalled()
  expect(bus.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({message:'早安',action:'core:happy'}))
  expect(playback.speech.line).not.toHaveBeenCalled()
  paint()
  paint()
  await vi.advanceTimersByTimeAsync(1)
  if(ok) expect(playback.speech.line).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({id:profile.id}),'lib-scene',expect.objectContaining({id:'happy-bright'}),
    expect.any(Function),expect.any(Number),expect.objectContaining({style:'bright',speed:1.12}))
  else expect(playback.speech.line).not.toHaveBeenCalled()
  close()
})

it('安全落地交给原生时钟，等真实反馈结束后再等完整空闲间隔',async()=>{
  const {bus,paint,close,opportunities}=testHouse()
  await vi.advanceTimersByTimeAsync(89_999)
  const at=Date.now(), sessionId='00112233445566778899aabbccddeeff'
  const plan=frozen()
  plan.kind='pet.land'
  vi.mocked(stimulate).mockResolvedValueOnce(plan)
  const data={type:'gesture',scene:'land',stage:'land',mapped:true,member:0,eventId:'physical-1',sessionId,at,expires:at+3000}
  bus.onmessage?.({data} as MessageEvent)
  bus.onmessage?.({data} as MessageEvent)
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.mocked(stimulate).mock.calls.filter(([,kind])=>kind==='pet.land'))
    .toEqual([[expect.anything(),'pet.land','physical-1',expect.objectContaining({sessionId,stage:'land',mapped:true})]])
  expect(opportunities()).toHaveLength(0)
  paint()
  await vi.advanceTimersByTimeAsync(1200)
  expect(stages()).toEqual(['playing','completed'])
  await vi.advanceTimersByTimeAsync(88_799)
  expect(opportunities()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1200)
  expect(opportunities()).toHaveLength(1)
  close()
})
