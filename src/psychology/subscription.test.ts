// @vitest-environment jsdom
import {act, renderHook} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import {invoke} from '@tauri-apps/api/core'
import {defaults, type Visual} from '../profiles/model'
import {acknowledge, stimulate, type LiveMind, type Plan} from './bridge'
import {useActivity, useWindowMind} from './useMind'

const listeners=new Set<()=>void>()
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true,invoke:vi.fn()}))
vi.mock('@tauri-apps/api/event',()=>({listen:async(_name:string,refresh:()=>void)=>{
  listeners.add(refresh)
  return ()=>listeners.delete(refresh)
}}))
vi.mock('../appearance/catalog',()=>({onCatalogChanged:async()=>vi.fn()}))
afterEach(()=>{listeners.clear();vi.resetAllMocks()})

const original={...defaults().pets[0]!,id:'A',revision:2}
const other={...original,id:'C'}
const ready=(revision:number):LiveMind=>({revision,enabled:true,events:[],idleRate:1,idleMs:90_000,
  tracking:false,catalogRevision:7})
const pending=()=>{
  let resolve!:(mind:LiveMind)=>void
  const promise=new Promise<LiveMind>(done=>{resolve=done})
  return {promise,resolve}
}
function subscribe(visual:Visual) {
  return renderHook(({pet,enabled})=>{
    const result=useWindowMind(pet,enabled)
    useActivity(pet,result.mind,false,false)
    return result
  },{initialProps:{pet:visual,enabled:true}})
}
async function broadcast(){
  await act(async()=>{for(const refresh of listeners) refresh()})
}
const rpc=vi.mocked(invoke)
const activity=()=>rpc.mock.calls.filter(([name])=>name==='psychology_activity').map(([,args])=>args)

it('另一只保存时，未决刷新保留本只的在线状态、原生修订与已起播票据',async()=>{
  const wait=pending()
  let updated=false
  const plan:Plan={kind:'pet.idle',revision:5,catalogRevision:7,version:1,decisionId:'C-1',reason:'selected'}
  rpc.mockImplementation(async (name,args)=>{
    if(name==='open_psychology'){
      if((args as {id:string}).id==='A')return ready(updated?4:3) as never
      return (updated ? wait.promise : ready(5)) as never
    }
    return (name==='report_psychology_fact'?plan:true) as never
  })
  const a=subscribe(original), c=subscribe(other)
  await act(async()=>{})
  expect(await stimulate(other,'pet.idle','first')).toEqual(plan)
  expect(await acknowledge(other,plan,'playing')).toBe(true)
  updated=true
  rpc.mockClear()
  await broadcast()
  expect(a.result.current.mind?.revision).toBe(4)
  expect(c.result.current).toEqual({status:'ready',mind:ready(5)})
  expect(activity()).toEqual([
    {visualRevision:2,revision:3,activity:'offline'},
    {visualRevision:2,revision:4,activity:'awake'},
  ])
  await stimulate(other,'pet.head','during')
  expect(rpc).toHaveBeenCalledWith('report_psychology_fact',expect.objectContaining({
    id:'C',visualRevision:2,revision:5,catalogRevision:7,eventId:'during',
  }))
  await act(async()=>wait.resolve(ready(5)))
  expect(activity()).toHaveLength(2)
  expect(await acknowledge(other,plan,'completed')).toBe(true)
  a.unmount()
  c.unmount()
  expect(activity().at(-1)).toEqual({visualRevision:2,revision:5,activity:'offline'})
})

it('旧请求晚到不覆盖新配置，最新刷新失败会离线并阻止后续事实',async()=>{
  const wait=pending()
  rpc.mockResolvedValue(true).mockResolvedValueOnce(ready(5))
  const hook=subscribe(original)
  await act(async()=>{})
  rpc.mockResolvedValueOnce(wait.promise)
  await broadcast()
  rpc.mockResolvedValueOnce(ready(6))
  await broadcast()
  await act(async()=>wait.resolve(ready(5)))
  expect(hook.result.current.mind?.revision).toBe(6)
  rpc.mockClear().mockRejectedValueOnce(Error('retired'))
  await broadcast()
  expect(hook.result.current.status).toBe('fault')
  expect(activity()).toEqual([{visualRevision:2,revision:6,activity:'offline'}])
  expect(await stimulate(original,'pet.idle','invalid')).toBeUndefined()
  expect(rpc.mock.calls.map(([name])=>name)).toEqual(['open_psychology','psychology_activity'])
  hook.unmount()
  expect(activity()).toHaveLength(1)
})

it('更换同版本原件、分离重连须重新开场，未决刷新中卸载只离线一次',async()=>{
  const attach=pending(), refresh=pending(), reopen=pending()
  rpc.mockResolvedValue(true).mockResolvedValueOnce(ready(5))
  const hook=subscribe(original)
  await act(async()=>{})
  rpc.mockResolvedValueOnce(true).mockResolvedValueOnce(attach.promise)
  hook.rerender({pet:other,enabled:true})
  expect(hook.result.current.status).toBe('loading')
  await act(async()=>attach.resolve(ready(5)))
  expect(hook.result.current.status).toBe('ready')
  hook.rerender({pet:other,enabled:false})
  expect(hook.result.current.status).toBe('detached')
  rpc.mockResolvedValueOnce(reopen.promise)
  hook.rerender({pet:other,enabled:true})
  expect(hook.result.current.status).toBe('loading')
  await act(async()=>reopen.resolve(ready(5)))
  rpc.mockClear().mockResolvedValueOnce(refresh.promise)
  await broadcast()
  expect(activity()).toHaveLength(0)
  hook.unmount()
  await act(async()=>refresh.resolve(ready(6)))
  expect(listeners.size).toBe(0)
  expect(activity()).toEqual([{visualRevision:2,revision:5,activity:'offline'}])
})
