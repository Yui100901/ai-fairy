// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { RuntimeEnvironment, pageEnvironment } from '../runtime/environment'
import { useWindowLines, type LinePhase } from './lines'

afterEach(cleanup)
it.each(['airborne','falling','collision','expired','blocked'] as const)(
  'only resumes a still-current phase after a declined release (%s)', mode => {
    const pet = defaults().pets[0]!
    const bus = { postMessage:vi.fn(), close:vi.fn(), onmessage:(_e:{data:unknown})=>{} }
    let now=100
    const env = { ...pageEnvironment, now:()=>now, channel:()=>bus as unknown as BroadcastChannel }
    const { result, rerender }=renderHook(({ phase, hard }:{ phase?:LinePhase; hard?:boolean })=>
      useWindowLines(pet,true,true,phase,!!hard), {
      initialProps:{},
      wrapper:({children})=><RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
    })
    act(()=>{ result.current.gesture('head',0,false,'ear',undefined,{partId:'ear-left',gesture:'release'}) })
    const eventId=bus.postMessage.mock.calls.find(([v])=>v.gesture==='release')![0].eventId
    const phases=()=>bus.postMessage.mock.calls.map(([v])=>v).filter(v=>v.type==='interaction')
    const decline=(member=0)=>act(()=>bus.onmessage({data:{type:'release-declined',eventId,member}}))
    rerender({phase:{stage:'release',round:1}})
    now+=20
    rerender({phase:{stage:'airborne',round:2}})
    decline(1)
    expect(phases()).toEqual([])
    now+=30
    if (mode==='falling' || mode==='collision') rerender({phase:{stage:mode,round:2}})
    if (mode==='blocked') rerender({phase:{stage:'airborne',round:2},hard:true})
    now+=mode==='expired'?1200:35
    decline()
    decline()
    const at=mode==='airborne'?120:150
    expect(phases()).toEqual(mode==='expired'||mode==='blocked'?[]:[
      expect.objectContaining({stage:mode,at,expires:at+1200}),
    ])
  },
)

it('accepts an exact part action only for a live receipt on the same member',()=>{
  const pet={...defaults().pets[0]!,group:{mode:'free' as const,copies:[1]}}
  const bus={postMessage:vi.fn(),close:vi.fn(),onmessage:(_e:{data:unknown})=>{}}
  const env={...pageEnvironment,now:()=>100,channel:()=>bus as unknown as BroadcastChannel}
  const {result,rerender}=renderHook(({silent})=>useWindowLines(pet,true,false,undefined,silent),{
    initialProps:{silent:false},
    wrapper:({children})=><RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  act(()=>result.current.gesture('body',1,false,'sack',undefined,{partId:'bag',gesture:'tap'}))
  const request=bus.postMessage.mock.calls.find(([d])=>d.type==='interaction')![0]
  const reply={type:'show',member:1,action:'email:wave',round:17,message:'信件',confirm:true,expires:1000,
    packBinding:true,partReceipt:request.eventId,interactionId:request.eventId}
  const receive=(fields:Record<string,unknown>)=>act(()=>bus.onmessage({data:{...reply,...fields}}))
  for(const fields of [{partReceipt:'fake'},{member:0},{action:'no/slash'},{sourceId:'library'},{confirm:false}]){
    receive(fields)
    expect(result.current.cue).toBeUndefined()
  }
  receive({})
  expect(result.current.cue?.action).toBe('email:wave')
  receive({round:18})
  expect(result.current.cue?.round).toBe(17)
  rerender({silent:true})
  rerender({silent:false})
  receive({})
  expect(result.current.cue).toBeUndefined()
})

it('sends only part/gesture on the existing head and body envelopes, guarding a real prop receipt separately', () => {
  const pet = { ...defaults().pets[0]!, group: { mode: 'free' as const, copies: [1] } }
  const bus = { onmessage: (_event: { data: unknown }) => {}, postMessage: vi.fn(), close: vi.fn() }
  const env = { ...pageEnvironment, now: () => 100, channel: () => bus as unknown as BroadcastChannel }
  const { result, rerender } = renderHook(({ blocked, accepting }) =>
    useWindowLines(pet, true, blocked, undefined, blocked, undefined, accepting), {
    initialProps: { blocked: false, accepting: false },
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  const tap = { partId: 'cheek-left', gesture: 'tap' as const, local: [1, 2, 3], x: .5 }
  const prop = { partId: 'hand', gesture: 'prop' as const }
  const issued = () => bus.postMessage.mock.calls.map(([m]) => m).filter(m => m.type !== 'state')
  act(() => {
    result.current.gesture('head', 1, false, 'cheek', undefined, tap)
    result.current.gesture('body', 0, false, 'bag', undefined, { partId: 'bag', gesture: 'grip' })
    result.current.gesture('head')
  })
  expect(issued()).toEqual([
    { type: 'gesture', scene: 'head', stage: 'head', hotspot: 'cheek', mapped: false, member: 1,
      partId: 'cheek-left', gesture: 'tap', eventId: expect.any(String), at: 100, expires: 3100 },
    { type: 'interaction', stage: 'body', round: 1, hotspot: 'bag', member: 0,
      partId: 'bag', gesture: 'grip', eventId: expect.any(String), at: 100, expires: 1300 },
    { type: 'gesture', scene: 'head', stage: 'head', hotspot: undefined, mapped: false, member: 0,
      eventId: expect.any(String), at: 100, expires: 3100 },
  ])
  const receive = () => act(() => result.current.gesture('body', 0, false, 'star', undefined, prop))
  rerender({ blocked: true, accepting: false })
  receive()
  expect(issued()).toHaveLength(3)
  rerender({ blocked: true, accepting: true })
  act(() => result.current.gesture('body', 0, false, 'bag', undefined, tap))
  receive()
  expect(issued()).toHaveLength(4)
  expect(issued().at(-1)).toMatchObject({ type: 'interaction', stage: 'body', hotspot: 'star', ...prop })
})

it('emits once per stage and ignores a previous throw, stale revision, expired or retired reply', () => {
  const pet = defaults().pets[0]!
  const bus = { onmessage: (_event: { data: unknown }) => {}, postMessage: vi.fn(), close: vi.fn() }
  const env = { ...pageEnvironment, now: () => 100, channel: () => bus as unknown as BroadcastChannel }
  const render = renderHook(({ phase, muted, revision }: { phase?: LinePhase; muted?: boolean; revision?: number }) =>
    useWindowLines({ ...pet, revision: revision ?? 1 }, true, true, phase, !!muted), {
    initialProps: { phase: { stage: 'release', round: 5 } },
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  const issued = () => bus.postMessage.mock.calls.map(([m]) => m).filter(m => m.type === 'interaction')
  const respond = (id: string, expires = 500) => act(() => bus.onmessage({ data: {
    type: 'show', textOnly: true, action: 'idle', interactionId: id, message: '碰！', member: 0, expires,
  } }))
  const release = issued()[0]!.eventId
  expect(Object.keys(issued()[0]!)).not.toContain('text')
  render.rerender({ phase: { stage: 'collision', round: 5 } })
  render.rerender({ phase: { stage: 'collision', round: 5 } })
  expect(issued()).toHaveLength(2)
  const impact = issued()[1]!.eventId
  respond(release)
  respond(impact, 100)
  expect(render.result.current.cue).toBeUndefined()
  respond(impact)
  expect(render.result.current.cue?.message).toBe('碰！')
  render.rerender({})
  expect(bus.postMessage).toHaveBeenCalledWith({ type: 'retire', eventId: impact })
  respond(impact)
  expect(render.result.current.cue).toBeUndefined()
  render.rerender({ muted: true })
  act(() => { render.result.current.detail('curious', 8, 'tail') })
  expect(issued()).toHaveLength(2)
  render.rerender({ revision: 2 })
  respond(impact)
  expect(render.result.current.cue).toBeUndefined()
})

it('keeps body replies pending across hotspots until a newer reply is displayed', () => {
  const pet = { ...defaults().pets[0]!, group: { mode: 'free' as const, copies: [1] } }
  const bus = { onmessage: (_event: { data: unknown }) => {}, postMessage: vi.fn(), close: vi.fn() }
  const env = { ...pageEnvironment, now: () => 100, channel: () => bus as unknown as BroadcastChannel }
  const { result, rerender } = renderHook((blocked: boolean) => useWindowLines(pet, true, blocked), {
    initialProps: false,
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  const poke = (member = 0, hotspot = 'sleeve') => {
    act(() => result.current.gesture('body', member, false, hotspot))
    return bus.postMessage.mock.calls.at(-1)![0].eventId as string
  }
  const reply = (interactionId: string, member = 0, round = 1) => act(() => bus.onmessage({data:{
    type: 'show', interactionId, member, round, action: 'idle', textOnly: true, confirm: true,
    message: interactionId, expires: 600,
  }}))
  const painted = () => bus.postMessage.mock.calls.filter(([msg]) => msg.type === 'painted')
  const first = poke()
  const second = poke()
  expect(first).not.toBe(second)
  reply(first, 1)
  expect(result.current.cue).toBeUndefined()
  reply(first)
  expect(result.current.cue?.message).toBe(first)
  reply(second, 0, 2)
  reply(first, 0, 3)
  expect(result.current.cue?.message).toBe(second)
  expect(painted()).toHaveLength(2)
  const priorMember = poke()
  const priorSpot = poke(1)
  const pending = poke(1, 'tail')
  reply(priorSpot, 1, 4)
  expect(result.current.cue?.message).toBe(priorSpot)
  reply(priorMember, 0, 5)
  expect(result.current.cue?.message).toBe(priorSpot)
  expect(painted()).toHaveLength(3)
  rerender(true)
  rerender(false)
  reply(pending, 1)
  expect(result.current.cue).toBeUndefined()
  const overflow = poke()
  for (let i=0; i<32; i++) poke()
  reply(overflow)
  expect(result.current.cue).toBeUndefined()
  expect(painted()).toHaveLength(3)
})
