// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { pageEnvironment } from '../runtime/environment'
import { opportunity } from '../runtime/opportunity'
import { scheduler } from '../runtime/presenter'
import { useSoloScene } from './scene'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })
const pet = defaults().pets[0]!
const view = {revision: 2, catalogRevision: 7, idleMs: 90_000}
const proposal = { ...view, kind: 'pet.idle', reason: 'selected', decisionId: 'scene-1',
  single: { action: 'playing', shortcut: {id:'ball', durationMs:2700}, member:0 } }

it.each([undefined, '01'])('waits for the native release clock and a visible first frame with awake=%s', async awake => {
  vi.useFakeTimers()
  const member = awake ? 1 : 0
  const rpc = vi.mocked(invoke).mockResolvedValueOnce(view)
    .mockResolvedValueOnce({reason:'quiet'}).mockResolvedValueOnce({...proposal, single: {...proposal.single, member}}).mockResolvedValue(true)
  const resolve = vi.fn(), random = vi.fn()
  const hook = renderHook(() => useSoloScene('same',resolve))
  expect(hook.result.current).toBeNull()
  await act(async()=>{})
  const bus = {postMessage:vi.fn(),close:vi.fn(),onmessage:undefined} as unknown as BroadcastChannel
  const host = scheduler({...pageEnvironment, random, channel:()=>bus},vi.fn())
  const close = host.connect()
  host.configure({speech:{phase:'idle',line:vi.fn(),stopLine:vi.fn()},busy:false,muted:false,voiceRevision:0},
    [{pet: awake ? {...pet, group: {mode:'free',copies:[1]}} : pet, open:true,blocked:false,mind:hook.result.current!}])
  if (awake) bus.onmessage?.({data:{type:'state', blocked:true, hardBlocked:false, awake}} as MessageEvent)
  await vi.advanceTimersByTimeAsync(89_999)
  expect(rpc).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(rpc).toHaveBeenCalledTimes(3)
  if (awake) expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({request:{kind:'pet.idle',detail:{awake}}})
  const latest = vi.mocked(bus.postMessage).mock.calls.at(-1)?.[0]
  expect(latest).toMatchObject({type:'show',shortcut:'ball',member,action:'playing',confirm:true})
  expect(random).not.toHaveBeenCalled()
  expect(resolve).not.toHaveBeenCalled()
  const painted = {data:{type:'painted',action:'playing',round:latest.round}} as MessageEvent
  bus.onmessage?.(painted)
  bus.onmessage?.(painted)
  await vi.advanceTimersByTimeAsync(2700)
  expect(rpc.mock.calls.map(([name])=>name)).toEqual(Array(5).fill('solo_scene'))
  expect(rpc.mock.calls.slice(-2).map(([,args])=>args)).toEqual(['playing','completed'].map(stage=>
    ({request:{op:'receipt',revision:2,decisionId:'scene-1',stage}})))
  close()
})

it('missing selected media cancels exactly once without reading a book or picking a replacement',async()=>{
  const chosen = {variant:{sourceId:'cafe',actionId:'tea:pause',allowFallback:false},
    target:{sourceId:'cafe',actionId:'tea:pause'}}
  const rpc=vi.mocked(invoke).mockResolvedValueOnce(view).mockResolvedValueOnce({...proposal,chosen}).mockResolvedValue(true)
  const resolve=vi.fn(async()=>undefined)
  const hook=renderHook(()=>useSoloScene('same',resolve))
  await act(async()=>{})
  const event=opportunity('clock','pet.idle',pet.id,0,'synthetic',100)
  expect(await hook.result.current?.plan(event,{scene:'idle',member:0},()=>true)).toBeUndefined()
  expect(resolve).toHaveBeenCalledExactlyOnceWith(chosen,7)
  expect(rpc).toHaveBeenCalledTimes(3)
  expect(rpc).toHaveBeenLastCalledWith('solo_scene',{request:{op:'receipt',revision:2,decisionId:'scene-1',stage:'cancelled'}})
})
