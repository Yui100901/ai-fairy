// @vitest-environment jsdom
import {act,renderHook} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {defaults} from '../profiles/model'
import {loadMind,reportActivity,type LiveMind} from './bridge'
import {useActivity,useHouseMinds,useWindowMind} from './useMind'
vi.mock('./bridge',()=>({reportActivity:vi.fn(),loadMind:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true}))
vi.mock('@tauri-apps/api/event',()=>({listen:async()=>vi.fn()}))
vi.mock('../appearance/catalog',()=>({onCatalogChanged:async()=>vi.fn()}))

it('只报告清醒、睡眠与离线边界，重复渲染不推进需求',()=>{
  const pet=defaults().pets[0]!
  const mind={revision:7} as LiveMind
  const hook=renderHook(({offline,sleep})=>useActivity(pet,mind,offline,sleep),
    {initialProps:{offline:false,sleep:false}})
  for(let i=0;i<100;i++)hook.rerender({offline:false,sleep:false})
  hook.rerender({offline:false,sleep:true})
  hook.rerender({offline:true,sleep:true})
  hook.rerender({offline:false,sleep:false})
  hook.unmount()
  expect(vi.mocked(reportActivity).mock.calls).toEqual(
    ['awake','sleep','offline','awake','offline'].map(stage=>[pet.revision,7,stage]))
})

const ready:LiveMind={revision:4,enabled:true,events:[],idleRate:1,idleMs:90_000,tracking:false,catalogRevision:2}

it('开场没有完成或失败时不放行基础行为，明确停用仍可取得原生基础策略',async()=>{
  const pet=defaults().pets[0]!
  const load=vi.mocked(loadMind)
  load.mockResolvedValueOnce(undefined).mockResolvedValueOnce({...ready,enabled:false}).mockResolvedValueOnce(ready)
  const hook=renderHook((revision:number)=>useWindowMind({...pet,revision},true),{initialProps:1})
  expect(hook.result.current).toEqual({status:'loading'})
  await act(async()=>{})
  expect(hook.result.current).toEqual({status:'fault'})
  await act(async()=>hook.rerender(2))
  expect(hook.result.current).toMatchObject({status:'disabled',mind:{idleMs:90_000}})
  await act(async()=>hook.rerender(3))
  expect(hook.result.current).toEqual({status:'ready',mind:ready})
  hook.unmount()
})

it('多只原件分批开场，台词库修订更新时重新加载，分身不重复开场',async()=>{
  const pet=defaults().pets[0]!
  const roster=Array.from({length:12},(_,i)=>({...pet,id:'p'+i,enabled:true,group:{mode:'free' as const,copies:[1,1]}}))
  let loading=0, peak=0
  const load=vi.mocked(loadMind).mockClear().mockImplementation(async()=>{
    peak=Math.max(peak,++loading)
    await Promise.resolve()
    loading--
    return ready
  })
  const hook=renderHook((revision:number)=>useHouseMinds(roster,true,revision),{initialProps:1})
  expect(hook.result.current.loading).toBe(true)
  await act(async()=>{})
  expect(peak).toBe(2)
  expect(hook.result.current.recipes?.size).toBe(12)
  expect(load).toHaveBeenCalledTimes(12)
  await act(async()=>hook.rerender(2))
  expect(load).toHaveBeenCalledTimes(24)
  hook.unmount()
})
