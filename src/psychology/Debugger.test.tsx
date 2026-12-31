// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { defaults } from '../profiles/model'
import { emptySnapshot } from './repository'
import { clearTraces, readMindState, type NativeTrace } from './bridge'
import type { MindState } from './engine'
import { simulationSettings, trialCopy, type Readout } from './debugger/runTrial'
import { Readings } from './debugger/Results'
import { PsychologyDebugger } from './Debugger'
import { InspectionContext } from './inspection'
import slow from '../../schemas/psychology/slow-warmup.json'
import { traitKeys, emotionKeys, type PsychologyModule, type Emotions, type Traits } from './config'

vi.mock('@tauri-apps/api/core', async importOriginal=>({...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke:vi.fn(),isTauri:vi.fn()}))
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn()}))
vi.mock('./bridge', () => ({readMindState:vi.fn(),clearTraces:vi.fn()}))
vi.mock('../appearance/catalog',async importOriginal=>({...await importOriginal<typeof import('../appearance/catalog')>(),queryCatalog:async()=>({revision:16,items:[]})}))
const config = slow as PsychologyModule
const [pet, other] = defaults().pets
const snapshot = {revision: 1, module: config, enabled: true, local: {tracking: true}}
const state = {
  owner:pet!.id,at:200,version:0,revision:1,active:[],recent:[],origins:[],history:[],seen:[],sequence:0,
  paused:false,needs:{},urgent:[],needUsage:[],mood:{valence:0,arousal:20},
  traits:Object.fromEntries(traitKeys.map(k=>[k,50])) as Traits,
  emotion:Object.fromEntries(emotionKeys.map(k=>[k,0])) as Emotions,
} as MindState
const click = (label:string) => fireEvent.click(screen.getByRole('button',{name:label}))
beforeEach(()=>{vi.mocked(isTauri).mockReturnValue(true);vi.mocked(listen).mockResolvedValue(()=>{})})
afterEach(()=>{cleanup();vi.resetAllMocks()})

function response(jobId:string,at=0){
  const left={at,cast:{A:{state:{...state,at},trust:{},development:{habitCount:0,offsets:{}}}}}
  return {jobId,revision:1,base:{},pages:[{left},{left},{left},{left}]}
}

test('web preview reports missing native support without a fallback, preserving the editor',()=>{
  vi.mocked(isTauri).mockReturnValue(false)
  render(<PsychologyDebugger pet={pet!} visible snapshot={emptySnapshot()}/>)
  click('隔离试算')
  expect(screen.getByText(/未连接 Rust 心理内核/)).toBeTruthy()
  expect(screen.queryByText('运行一步')).toBeNull()
  click('时间轴与对照')
  fireEvent.click(screen.getByText('合成时间轴 JSON'))
  click('导出合成场景')
  expect((screen.getByLabelText('合成时间轴') as HTMLTextAreaElement).value).not.toContain(pet!.id)
  expect(invoke).not.toHaveBeenCalled()
  expect(readMindState).not.toHaveBeenCalled()
})

test('comfort replay edits synthetic grants independently without copying live assignments',()=>{
  vi.mocked(isTauri).mockReturnValue(false)
  render(<PsychologyDebugger pet={pet!} visible snapshot={emptySnapshot()}/>)
  click('时间轴与对照')
  click('受惊后安慰')
  fireEvent.click(screen.getByText('角色初值和双向信任'))
  const select=(actor:string)=>fireEvent.change(screen.getByLabelText('编辑角色'),{target:{value:actor}})
  const permission=screen.getByLabelText('原地安慰（仅试算）') as HTMLSelectElement
  expect(permission.value).toBe('unbound')
  select('B')
  expect(permission.value).toBe('true')
  fireEvent.change(permission,{target:{value:'false'}})
  select('C')
  expect(permission.value).toBe('true')
  fireEvent.change(permission,{target:{value:'unbound'}})
  fireEvent.click(screen.getByText('合成时间轴 JSON'))
  click('导出合成场景')
  const output=JSON.parse((screen.getByLabelText('合成时间轴') as HTMLTextAreaElement).value)
  expect(output.initial).toEqual({B:{comfort:false,trust:{C:75}},C:{trust:{B:10}}})
  expect(invoke).not.toHaveBeenCalled()
})

test('the live chain shows the voice source, fallback and cancellation without replaying it',async()=>{
  const row={traceId:'paint',at:70,source:'house' as const,kind:'pet.summon' as const,
    before:2,after:2,stage:'execution' as const}
  vi.mocked(readMindState).mockResolvedValue({state,version:2,now:200,revision:1,traces:[
    {...row,reason:'voice-audio',metrics:{fallback:1,needsGrant:1,speed:1}},
    {...row,at:80,reason:'voice-cancelled'},
  ]})
  render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  expect(await screen.findByText(/执行 · house · 台词原音/)).toBeTruthy()
  expect(screen.getByText(/替代 1 · 合成需授权 1 · 支持语速 1/)).toBeTruthy()
  expect(screen.getByText(/执行 · house · 朗读被抢占或配置已变/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
})

test('live decisions display and filter native score terms, targets and cooldown',async()=>{
  const decision:NativeTrace={traceId:'choice',at:70,source:'clock' as const,kind:'pet.idle' as const,
    before:1,after:2,stage:'decision' as const,reason:'selected',
    metrics:{temperature:0.75,omitted:2},rows:[
      {id:'observe',reason:'candidate',metrics:{preference:1.2,probability:.73},
        requested:{sourceId:'test',actionId:'test:wave'},
        actual:{sourceId:'builtin',actionId:'core:thinking'},
        terms:[{field:'emotion.fear',score:2.028}]},
      {id:'play',reason:'cooldown',metrics:{remainingMs:125}},
    ]}
  vi.mocked(readMindState).mockResolvedValue({state,version:2,now:200,revision:1,traces:[decision]})
  render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  expect(await screen.findByText(/温度 0.75 · 超出明细上限，省略条数 2/)).toBeTruthy()
  expect(screen.getByText(/实际概率 73%/)).toBeTruthy()
  expect(screen.getByText(/请求 test\/test:wave/)).toBeTruthy()
  expect(screen.getByText(/解析目标 builtin\/core:thinking/)).toBeTruthy()
  expect(screen.getByText(/剩余 ms 125/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('原因或规则'),{target:{value:'emotion.fear'}})
  expect(screen.getByText(/emotion.fear · 分项 2.028/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
})

test('receipts show painted resources and distinguish a capped need from a recovery',async()=>{
  const row={traceId:'done',at:70,source:'clock' as const,kind:'pet.idle' as const,before:1,after:2}
  vi.mocked(readMindState).mockResolvedValue({state,version:2,now:200,revision:1,traces:[
    {...row,stage:'execution',reason:'playing',rows:[{id:'play',reason:'painted',
      requested:{sourceId:'test',actionId:'test:jump'},actual:{sourceId:'builtin',actionId:'core:happy',roles:['initiator']},
      metrics:{fallback:1}}]},
    {...row,at:80,stage:'settlement',reason:'completed',rows:[
      {id:'needs.play',reason:'recovered',metrics:{before:80,after:60,delta:-20}},
      {id:'needs.attention',reason:'daily-limit',metrics:{before:40,after:40,delta:0}},
      {id:'needs.social',reason:'interval-recovery',metrics:{before:80,after:78,delta:-2}},
      {id:'needs.social',reason:'interval-only',metrics:{before:78,after:78,delta:0}},
      {id:'needs.food',reason:'not-recovering',metrics:{before:20,after:20,delta:0}},
    ]},
  ]})
  render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  expect(await screen.findByText(/实际素材 builtin\/core:happy · 发起者/)).toBeTruthy()
  expect(screen.getByText(/需求已恢复/)).toBeTruthy()
  expect(screen.getByText(/原值 80 · 新值 60 · 增量 -20/)).toBeTruthy()
  expect(screen.getByText(/今日次数已用完/)).toBeTruthy()
  expect(screen.getByText(/按实际时长恢复/)).toBeTruthy()
  expect(screen.getByText(/原值 80 · 新值 78 · 增量 -2/)).toBeTruthy()
  expect(screen.getByText(/按时间恢复，不额外结算/)).toBeTruthy()
  expect(screen.getByText(/未进入有效恢复时段/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
})

test('freeze, page, filter and copy numeric readouts without crossing same-name originals',async()=>{
  const row={
    traceId:'sample',at:70,source:'window' as const,kind:'touch.poke.confirmed' as const,
    before:0,after:1,reason:'perceived',stage:'event' as const,
    rows:[{id:'touch',reason:'locked',metrics:{count:7,anger:.85}}],
  }
  const base={state,version:0,now:200,revision:1}
  vi.mocked(readMindState).mockResolvedValueOnce({...base,traces:[row],cursor:5})
    .mockResolvedValueOnce({...base,traces:[{...row,traceId:'old',at:35}]})
    .mockResolvedValue({...base,traces:[row]})
  const view=render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  expect(await screen.findByText(/取样 200/)).toBeTruthy()
  expect(screen.getByText(/生气率 85%/)).toBeTruthy()
  expect(screen.getByText(/本轮锁定/)).toBeTruthy()
  expect(screen.getByText(/次数 7/)).toBeTruthy()
  click('冻结视图')
  expect((screen.getByText('刷新现场') as HTMLButtonElement).disabled).toBe(true)
  click('读取更早记录')
  expect(await screen.findByText(/现场事件 · 2 条/)).toBeTruthy()
  expect(readMindState).toHaveBeenLastCalledWith(pet!.id,5)
  fireEvent.change(screen.getByLabelText('原因或规则'),{target:{value:'absent'}})
  expect(screen.getByText(/暂无符合条件/)).toBeTruthy()
  click('复制脱敏数值到试算')
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>response((args as {jobId:string}).jobId) as never)
  click('运行一步')
  await waitFor(()=>expect(screen.getByText(/1\/64 步/)).toBeTruthy())
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('simulate_psychology',expect.objectContaining({
    request:expect.objectContaining({copy:trialCopy(state),single:true,until:1})}))
  expect(JSON.stringify(vi.mocked(invoke).mock.calls[0])).not.toContain(pet!.id)
  expect(clearTraces).not.toHaveBeenCalled()
  view.rerender(<PsychologyDebugger pet={{...other!,name:pet!.name}} visible snapshot={snapshot}/>)
  await waitFor(()=>expect(readMindState).toHaveBeenCalledWith(other!.id))
  expect(screen.queryByText(/取样 200/)).toBeNull()
  expect(screen.queryByText(/85%/)).toBeNull()
})

test('copy excludes event identity, extra fields, partner keys, histories, source slots and cooldowns',()=>{
  const copy=trialCopy({...state,emotion:{...state.emotion,...{private:3}},
    recent:[{kind:'pet.idle',rootId:'private',subject:'private',result:'perceived',salience:1,at:1,expires:2}]})
  expect(Object.keys(copy)).toEqual(['traits','emotion','mood','needs'])
  expect(JSON.stringify(copy)).not.toContain('private')
})


test('a changed version cannot append a page to a frozen diagnostic view',async()=>{
  const base={state,version:0,now:200,revision:1,traces:[]}
  vi.mocked(readMindState).mockResolvedValueOnce({...base,cursor:10}).mockResolvedValue({...base,version:1})
  const stop=vi.fn()
  vi.mocked(listen).mockResolvedValueOnce(stop)
  const view=render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  await screen.findByText(/取样 200/)
  click('冻结视图')
  expect(stop).toHaveBeenCalledOnce()
  click('读取更早记录')
  expect(await screen.findByText(/现场已更新/)).toBeTruthy()
  expect(screen.getByText(/状态 0 · 取样 200/)).toBeTruthy()
  view.rerender(<PsychologyDebugger pet={pet!} visible={false} snapshot={snapshot}/>)
  expect(screen.queryByText(/取样 200/)).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
})

test('only one current read is in flight and hiding releases the subscription',async()=>{
  const stop=vi.fn()
  let notify=()=>{}
  vi.mocked(listen).mockImplementation(async (_name,fn)=>{
    notify=()=>fn({event:'psychology-state-changed',id:1,payload:pet!.id} as never)
    return stop
  })
  const first={state,version:0,now:200,revision:1,traces:[]}
  let finish=()=>{}
  vi.mocked(readMindState).mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve(first)}))
    .mockResolvedValue({...first,state:{...state,at:300}})
  const view=render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  await waitFor(()=>expect(readMindState).toHaveBeenCalledTimes(1))
  act(()=>{notify();notify();notify()})
  expect(readMindState).toHaveBeenCalledTimes(1)
  await act(async()=>finish())
  expect(await screen.findByText(/取样 300/)).toBeTruthy()
  expect(readMindState).toHaveBeenCalledTimes(2)
  view.rerender(<PsychologyDebugger pet={pet!} visible={false} snapshot={snapshot}/>)
  expect(stop).toHaveBeenCalledOnce()
  notify()
  expect(readMindState).toHaveBeenCalledTimes(2)
})

test('copy to replay is local and does not include tracking, labels or disabled growth',async()=>{
  const profile={...snapshot,local:{tracking:true,sourceName:'private',growth:'habits' as const},
    development:{offsets:{courage:2},revision:4,lastStep:{},habitCount:1}}
  expect(simulationSettings(profile).offsets).toBeUndefined()
  expect(JSON.stringify(simulationSettings(profile))).not.toContain('private')
  vi.mocked(readMindState).mockResolvedValue({state,version:0,now:200,revision:1,traces:[]})
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>response((args as {jobId:string}).jobId) as never)
  render(<PsychologyDebugger pet={pet!} visible snapshot={profile}/>)
  await screen.findByText(/取样 200/)
  click('复制脱敏数值到试算')
  click('时间轴与对照')
  expect(screen.getByLabelText<HTMLSelectElement>('起点').value).toBe('copy')
  expect(screen.queryByText('导出合成场景')).toBeNull()
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('simulate_psychology',expect.objectContaining({
    request:expect.objectContaining({copy:trialCopy(state)})
  })))
  const sent=JSON.stringify(vi.mocked(invoke).mock.calls[0])
  expect(sent).not.toContain('private')
  expect(sent).not.toContain('tracking')
  expect(sent).not.toContain(pet!.id)
})

test('需求计时按原生速率和下个门槛展示，试算副本不带预测', () => {
  const awake: Readout = {...state, needs:{rest:20}, needReadings:{
    rest:{activity:'awake',perMinute:2,edge:'enter',threshold:70,etaMs:1_500_000,blocked:null},
  }}
  const view = render(<Readings state={state} config={config}/>)
  expect(screen.getByText('需求未启用')).toBeDefined()
  view.rerender(<Readings state={awake} config={config}/>)
  expect(screen.getByText(/清醒 \+2 点\/分钟.*进入急需门槛 70.*预计 25 分钟/)).toBeDefined()
  expect(trialCopy(awake)).not.toHaveProperty('needReadings')
  const asleep: Readout = {...awake, needs:{rest:70}, urgent:['rest'], needReadings:{
    rest:{activity:'sleep',perMinute:-5,edge:'exit',threshold:35,etaMs:420_000,blocked:null},
  }}
  view.rerender(<Readings state={asleep} config={config}/>)
  expect(screen.getByText(/休息中 -5 点\/分钟.*退出急需门槛 35.*预计 7 分钟/)).toBeDefined()
  view.rerender(<Readings state={{...asleep, needReadings:{
    rest:{activity:'offline',perMinute:0,edge:'exit',threshold:35,etaMs:null,blocked:'daily-limit'},
  }}} config={config}/>)
  expect(screen.getByText(/离线 0 点\/分钟.*当前状态下无法到达.*今日恢复次数已用完/)).toBeDefined()
  expect(screen.queryByText(/进入急需门槛/)).toBeNull()
})

test('freezing, switching originals and leaving live view retire late reads without replay',async()=>{
  const waits: ((at:number)=>void)[]=[]
  vi.mocked(readMindState).mockImplementation(id=>new Promise(resolve=>{
    waits.push(at=>resolve({revision:1,now:at,version:at,state:{...state,owner:id,at,version:at},traces:[]}))
  }))
  const view=render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  await waitFor(()=>expect(waits).toHaveLength(1))
  await act(async()=>waits[0]!(1))
  click('刷新现场')
  await waitFor(()=>expect(waits).toHaveLength(2))
  click('冻结视图')
  await act(async()=>waits[1]!(2))
  expect(screen.getByText(/状态 1 · 取样 1/)).toBeTruthy()
  click('继续更新')
  await waitFor(()=>expect(waits).toHaveLength(3))
  view.rerender(<PsychologyDebugger pet={{...other!,name:pet!.name}} visible snapshot={snapshot}/>)
  await waitFor(()=>expect(waits).toHaveLength(4))
  await act(async()=>{ waits[3]!(4); waits[2]!(3) })
  expect(screen.getByText(/状态 4 · 取样 4/)).toBeTruthy()
  click('刷新现场')
  await waitFor(()=>expect(waits).toHaveLength(5))
  click('隔离试算')
  await act(async()=>waits[4]!(5))
  click('现场只读')
  await waitFor(()=>expect(waits).toHaveLength(6))
  expect(screen.queryByText(/状态 5 · 取样 5/)).toBeNull()
  view.unmount()
  await act(async()=>waits[5]!(6))
  expect(invoke).not.toHaveBeenCalled()
})

test('only a visible page with a matching saved projection can observe window gestures', async () => {
  const stop = vi.fn()
  const observe = vi.fn(() => stop)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  try {
    const row = { state, version: 0, revision: 1, now: 200, traces: [] }
    vi.mocked(readMindState).mockResolvedValue(row).mockRejectedValueOnce(Error('offline'))
    const view = render(<InspectionContext.Provider value={observe}>
      <PsychologyDebugger pet={pet!} visible snapshot={snapshot} />
    </InspectionContext.Provider>)
    await screen.findByText(/暂时无法读取现场状态/)
    expect(observe).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '冻结视图' }) as HTMLButtonElement).disabled).toBe(true)
    click('刷新现场')
    await waitFor(() => expect(observe).toHaveBeenCalledWith({ id: pet!.id, visualRevision: pet!.revision, revision: 1 }))
    click('冻结视图')
    expect(stop).not.toHaveBeenCalled()
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(stop).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(observe).toHaveBeenCalledTimes(2)
    expect(readMindState).toHaveBeenCalledTimes(2)
    vi.mocked(readMindState).mockResolvedValueOnce({ ...row, revision: 2 })
    click('继续更新')
    await screen.findByText(/配置已变/)
    expect(stop).toHaveBeenCalledTimes(2)
    view.unmount()
    expect(observe).toHaveBeenCalledTimes(2)
  } finally {
    hidden.mockRestore()
  }
})
