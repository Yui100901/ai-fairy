// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { emotionKeys } from '../config'
import { Author } from '../Author'
import { Trial } from './Trial'
import { Replay } from './Replay'
import { sampleRecipe } from './timeline'
import type { Simulation } from './runTrial'

vi.mock('@tauri-apps/api/core', async importOriginal=>({...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke:vi.fn(),isTauri:vi.fn()}))
const config=sampleRecipe()
const state = {
  at:0,active:[],recent:[],origins:[],needs:{},urgent:[],mood:{valence:0,arousal:20},
  traits:config.traits,emotion:Object.fromEntries(emotionKeys.map(k=>[k,0])),
}
const click = (label:string) => fireEvent.click(screen.getByRole('button',{name:label}))
beforeEach(()=>{vi.mocked(isTauri).mockReturnValue(true)})
afterEach(()=>{cleanup();vi.resetAllMocks()})

function response(jobId:string,at=0){
  const left={at,cast:{A:{state:{...state,at},trust:{},development:{habitCount:0,offsets:{}}}}}
  return {jobId,revision:1,base:{},pages:[{left},{left},{left},{left}]}
}

test('undo and hiding the workbench cancel a draft trial even when the public revision is unchanged',async()=>{
  vi.mocked(invoke).mockImplementation(async cmd=>{
    if(cmd==='query_action_catalog') return {revision:1,items:[]} as never
    if(cmd==='read_psychology_presets') return {revision:0,presets:[]} as never
    if(cmd==='simulate_psychology') return new Promise(()=>{})
  })
  const props={pets:[],visible:true,confirm:vi.fn(),onDirty:vi.fn(),onBusy:vi.fn()}
  const view=render(<Author {...props}/>)
  fireEvent.change(screen.getByLabelText('勇敢'),{target:{value:'88'}})
  click('隔离试算')
  expect(screen.getByText('语气预览 · 本地模拟')).toBeTruthy()
  expect(invoke).not.toHaveBeenCalledWith('preview_voice_expression',expect.anything())
  const start=()=>{
    click('运行一步')
    const [name,args]=vi.mocked(invoke).mock.lastCall!
    expect(name).toBe('simulate_psychology')
    return args as {jobId:string;request:Simulation}
  }
  const first=start()
  expect(first.request.config.traits?.courage).toBe(88)
  click('撤销')
  expect(invoke).toHaveBeenLastCalledWith('cancel_psychology_simulation',{jobId:first.jobId})
  const second=start()
  expect(second.request.config.traits?.courage).toBe(20)
  expect(second.request.config.revision).toBe(first.request.config.revision)
  view.rerender(<Author {...props} visible={false}/>)
  expect(invoke).toHaveBeenLastCalledWith('cancel_psychology_simulation',{jobId:second.jobId})
})

test('single-step sends the draft, patches and elapsed time only to a native trial',async()=>{
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>{
    const {jobId,request}=args as {jobId:string;request:Simulation}
    return response(jobId,request.until*500) as never
  })
  render(<Trial config={config}/>)
  fireEvent.change(screen.getByLabelText('推进时间（毫秒）'),{target:{value:'500'}})
  fireEvent.click(screen.getByText('调整本次试算的性格和情绪'))
  fireEvent.change(screen.getByLabelText('情绪 · 恐惧'),{target:{value:'60'}})
  click('运行一步')
  expect(await screen.findByText(/虚拟时间 500 ms · 1\/64 步/)).toBeTruthy()
  click('运行一步')
  expect(await screen.findByText(/虚拟时间 1000 ms · 2\/64 步/)).toBeTruthy()
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('simulate_psychology',expect.objectContaining({
    request:{config,until:2,single:true,script:expect.objectContaining({
      size:3,seed:42,steps:[
        expect.objectContaining({kind:'lift.shake.confirmed',patch:{emotion:{fear:60}},waitMs:500}),
        expect.objectContaining({kind:'lift.shake.confirmed',patch:{},waitMs:500}),
      ],
    })},
  }))
  click('重置试算')
  expect(screen.getByText(/虚拟时间 0 ms · 0\/64 步/)).toBeTruthy()
  expect(invoke).toHaveBeenCalledTimes(2)
})

test('single-step rejects a response from the wrong recipe revision',async()=>{
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>({...response((args as {jobId:string}).jobId,500),revision:9}) as never)
  render(<Trial config={config}/>)
  click('运行一步')
  expect((await screen.findByRole('alert')).textContent).toContain('修订不符')
  expect(screen.getByText(/虚拟时间 0 ms · 0\/64 步/)).toBeTruthy()
})

test('comparison jumps to the native first difference and keeps the draft private',async()=>{
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>{
    const {jobId,request}=args as {jobId:string;request:Simulation}
    const payload=response(jobId)
    if(!request.contrast) return payload as never
    return {...payload,difference:1,pages:payload.pages.map(({left})=>({left,right:left}))} as never
  })
  render(<Replay config={{...config,id:'draft-only'}}/>)
  fireEvent.change(screen.getByLabelText('起点'),{target:{value:'current'}})
  fireEvent.click(screen.getByLabelText('固定种子，对照一项参数'))
  await screen.findByText('首次分歧 · 第 2 步')
  click('首次分歧 · 第 2 步')
  expect(screen.getByText(/第 2\/3 步/)).toBeTruthy()
  expect(screen.queryByText('导出合成场景')).toBeNull()
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenLastCalledWith('simulate_psychology',expect.objectContaining({
    request:expect.objectContaining({config:expect.objectContaining({id:'draft-only'}),until:3,
      contrast:{field:'courage',value:90},script:expect.objectContaining({seed:42})}),
  }))
})

test('seeking reuses cached pages, batch work is a single cancellable task and unmount releases it',async()=>{
  vi.mocked(invoke).mockImplementation(async (cmd,args)=>{
    const {jobId,request}=args as {jobId:string;request:{batch?:unknown}}
    if(cmd==='simulate_psychology'&&request.batch) return new Promise(()=>{})
    return response(jobId) as never
  })
  const view=render(<Replay config={config}/>)
  expect(await screen.findByText(/虚拟时间 0 ms/)).toBeTruthy()
  click('快进至结尾')
  click('回到初值')
  click('单步')
  expect(invoke).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText(/从当前步批量试算/))
  click('连续生活 100 分钟')
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('simulate_psychology',expect.objectContaining({
    request:expect.objectContaining({until:1,batch:{total:100,continuous:true,actor:'A'}})}))
  const job=vi.mocked(invoke).mock.calls[1]![1] as {jobId:string}
  view.unmount()
  expect(invoke).toHaveBeenLastCalledWith('cancel_psychology_simulation',{jobId:job.jobId})
})

test('late replies after edits cannot replace the new simulation',async()=>{
  let finish:()=>void=()=>{}
  vi.mocked(invoke).mockImplementation(async (cmd,args)=>{
    const {jobId,request}=args as {jobId:string;request:{script:{seed:number}}}
    if(cmd!=='simulate_psychology') return
    if(request.script.seed===42) return new Promise(resolve=>{finish=()=>resolve(response(jobId,900) as never)})
    return response(jobId,10) as never
  })
  render(<Replay config={config}/>)
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1))
  fireEvent.change(screen.getByLabelText('随机种子'),{target:{value:'99'}})
  expect(await screen.findByText(/虚拟时间 10 ms/)).toBeTruthy()
  await act(async()=>finish())
  expect(screen.queryByText(/虚拟时间 900 ms/)).toBeNull()
  expect(invoke).toHaveBeenCalledTimes(3)
})

test('the slow feedback fixture sends one isolated timeline with a release and a later receipt',async()=>{
  vi.mocked(invoke).mockImplementation(async (_cmd,args)=>response((args as {jobId:string}).jobId) as never)
  render(<Replay config={config}/>)
  click('急晃后落地 · 慢热反馈')
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('simulate_psychology',expect.objectContaining({
    request:expect.objectContaining({
      config:expect.objectContaining({id:'slow-warmup-feedback'}),
      script:expect.objectContaining({
        draw:.5,
        steps:[
          expect.objectContaining({kind:'lift.shake.confirmed',waitMs:0}),
          expect.objectContaining({kind:'sim.handoff',waitMs:2000}),
          expect.objectContaining({kind:'sim.finish',waitMs:1000}),
          expect.objectContaining({kind:'pet.idle',waitMs:90_000}),
        ],
      }),
      until:4,
    }),
  })))
  click('改用种子')
  await waitFor(()=>expect(screen.getByText(/虚拟时间 0 ms/)).toBeTruthy())
  const last=vi.mocked(invoke).mock.lastCall![1] as {request:{script:{draw?:number}}}
  expect(last.request.script.draw).toBeUndefined()
})
