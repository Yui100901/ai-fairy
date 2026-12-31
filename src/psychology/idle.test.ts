import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults, type Group } from '../profiles/model'
import { scheduler, type Playback } from '../runtime/presenter'
import type { RuntimeRules } from '../runtime/rules'
import { initialState } from './engine'
import { idleDelay, idleSettings, type IdleRecipe } from './idle'
import { acknowledge, stimulate } from './live'
import { builtinPresets } from './presets'
import { derived, resolvePsychology } from './resolve'

vi.mock('./live', () => ({stimulate:vi.fn(),acknowledge:vi.fn(),recordDecision:vi.fn()}))
const module = builtinPresets[0]!.module
const snapshot = {revision:1,enabled:true,module,local:{}}
const effective = resolvePsychology(snapshot)!
const profile = defaults().pets[0]!

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(stimulate).mockImplementation(async pet => {
    const now = Date.now()
    return {...effective,snapshot,now,state:initialState(module,pet.id,now)}
  })
  vi.mocked(acknowledge).mockResolvedValue(true)
})
afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

function testHouse(rate = 1, group?: Group) {
  const bus = {postMessage:vi.fn(),close:vi.fn(),onmessage:undefined} as unknown as BroadcastChannel
  const random = vi.fn(() => .1)
  const host = scheduler({now:Date.now, random,
    delay:(fn,n) => setTimeout(fn,n) as unknown as number,cancel:clearTimeout,
    visible:()=>true,watch:()=>()=>{},channel:()=>bus},vi.fn())
  const close = host.connect()
  const playback: Playback = {busy:false,muted:false,voiceRevision:0,speech:{phase:'idle',line:vi.fn(),stopLine:vi.fn()}}
  const pet = {...profile,group}
  const mind: IdleRecipe = {revision:1,events:['pet.idle'],rate}
  function update(options: Partial<Playback> = {}, recipe = mind) {
    host.configure({...playback,...options},[{pet,mind:recipe,open:true,blocked:false}])
  }
  function paint() {
    const latest = vi.mocked(bus.postMessage).mock.calls.at(-1)?.[0]
    bus.onmessage?.({data:{type:'painted',round:latest.round,action:latest.action}} as MessageEvent)
  }
  update()
  return {bus,random,update,paint,close,mind}
}

it('基础与规则相同换算，0 关闭，固定倍率不重复应用性格', () => {
  expect(idleDelay(90_000,.75)).toBe(120_000)
  expect(idleDelay(90_000,1.5)).toBe(60_000)
  expect([idleDelay(0),idleDelay(90_000,0),idleDelay(1,2),idleDelay(4_000_000,.5)]).toEqual([0,0,10_000,3_600_000])
  const source = {candidates:[{event:'pet.idle',afterMs:90_000}]} as RuntimeRules
  const settings = idleSettings(90,source,{revision:1,rate:.75,events:[]})
  expect(settings.seconds).toBe(120)
  expect(settings.rules!.candidates[0]!.afterMs).toBe(120_000)
  expect(source.candidates[0]!.afterMs).toBe(90_000)
  expect(derived({...effective.module.traits,extraversion:100}).idleRate)
    .toBeGreaterThan(derived({...effective.module.traits,extraversion:0}).idleRate)
})

it('自由分身在同一预算内轮转，收到真实绘制后才写入一次冷却与完成回执', async () => {
  const {bus,random,close,paint} = testHouse(1.5,{mode:'free',copies:[1,1]})
  await vi.advanceTimersByTimeAsync(59_999)
  expect(stimulate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(stimulate).toHaveBeenCalledOnce()
  expect(random).toHaveBeenCalledOnce()
  expect(bus.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({type:'show',confirm:true,member:0}))
  expect(acknowledge).not.toHaveBeenCalled()
  paint()
  paint()
  await vi.advanceTimersByTimeAsync(1500)
  expect(vi.mocked(acknowledge).mock.calls.map(call => call[2])).toEqual(['playing','completed'])
  await vi.advanceTimersByTimeAsync(58_500)
  expect(bus.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({type:'show',member:1}))
  close()
  expect(vi.mocked(acknowledge).mock.calls.map(call => call[2])).toEqual(['playing','completed','cancelled'])
})

it('抢占、无绘制和配置过期都不能写入成功回执', async () => {
  const {update,close,paint,mind} = testHouse(.75)
  await vi.advanceTimersByTimeAsync(120_000)
  update({busy:true})
  paint()
  expect(vi.mocked(acknowledge).mock.calls.map(call => call[2])).toEqual(['cancelled'])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(stimulate).toHaveBeenCalledOnce()
  update()
  await vi.advanceTimersByTimeAsync(121_300)
  expect(vi.mocked(acknowledge).mock.calls.map(call => call[2])).toEqual(['cancelled','cancelled'])
  update({},{...mind,revision:2})
  await vi.advanceTimersByTimeAsync(120_000)
  expect(acknowledge).toHaveBeenCalledTimes(2)
  close()
})

it('一次安静决定之后等待下次机会，不回退到旧的空闲动作', async () => {
  const {random,bus,close} = testHouse()
  random.mockReturnValue(.999)
  await vi.advanceTimersByTimeAsync(179_999)
  expect(random).toHaveBeenCalledOnce()
  expect(bus.postMessage).toHaveBeenCalledExactlyOnceWith({type:'ready'})
  close()
})
