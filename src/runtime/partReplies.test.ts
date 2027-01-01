import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { scheduler, type Playback } from './presenter'
import type { NativePlan, SceneFacts } from './nativeScene'
import type { Opportunity } from './opportunity'
import { windowTouch } from './windowTouch'

const pet={...defaults().pets[0]!,packId:'pack-123456789012345678901234',group:{mode:'free' as const,copies:[1]}}
const part={ruleId:'mail',partId:'bag',gesture:'tap' as const,action:'star:wave'}
const line={id:'note',text:'寄给你的星光。',priority:0,weight:1,cooldown:0,scene:'play' as const,voice:'tts' as const}
const fact=(eventId='evt')=>({type:'interaction',stage:'body',hotspot:'sack',partId:'bag',gesture:'tap',
  member:1,round:3,eventId,at:Date.now(),expires:Date.now()+1200})
beforeEach(()=>{vi.useFakeTimers()})
afterEach(()=>{vi.useRealTimers()})

function house(answer:NativePlan['ticket']['single']={member:1,part,action:'idle',line,libraryId:'book'}) {
  const bus={postMessage:vi.fn(),close:vi.fn(),onmessage:undefined} as unknown as BroadcastChannel
  const host=scheduler({now:Date.now,random:()=>0,visible:()=>true,channel:()=>bus,
    delay:(fn,ms)=>setTimeout(fn,ms) as unknown as number,cancel:clearTimeout,watch:()=>()=>{}},vi.fn())
  const close=host.connect()
  const receipt=vi.fn(async (_stage:string)=>true)
  const speech={phase:'idle' as const,line:vi.fn(),stopLine:vi.fn()}
  const playback: Playback={speech,api:{readAudio:vi.fn()},busy:false,muted:false,voiceRevision:0}
  const send=(data:unknown)=>bus.onmessage?.({data} as MessageEvent)
  const select=vi.fn(async(e:Opportunity,_facts:SceneFacts)=>e.name==='pet.summon'?undefined:{ticket:{single:answer},receipt})
  const target={pet,open:true,blocked:false,libraryId:'book',mind:{revision:4,catalogRevision:1,idleMs:0,plan:select}}
  host.configure(playback,[target])
  const shown=()=>vi.mocked(bus.postMessage).mock.calls.map(([v])=>v).filter(v=>v.type==='show')
  const paint=(v=shown().at(-1))=>send({type:'painted',round:v.round,action:v.action})
  select.mockClear()
  return {close,send,shown,paint,select,receipt,speech,host,target,playback}
}

it('forwards only a paired part and gesture on the existing owner envelope',()=>{
  const request=fact()
  const tap=windowTouch(pet,{...request,x:12,y:7,action:'fake',rules:[],libraryId:'other'},Date.now())
  if(typeof tap==='string') throw Error(tap)
  expect(tap.signal).toEqual({partId:'bag',gesture:'tap',stage:'body',hotspot:'sack',specific:true,round:3})
  for(const bad of [{gesture:undefined},{partId:undefined},{partId:'a.z'},{partId:'x'.repeat(65)},
    {gesture:'constructor'},{member:2},{revision:pet.revision+1}]){
    expect(windowTouch(pet,{...request,...bad},Date.now())).toBe('invalid')
  }
  expect(windowTouch(pet,{...request,gesture:undefined,partId:undefined},Date.now())).toHaveProperty('scene','play')
})

it('starts a direct binding once on the matching paint and speaks only from the selected library',async()=>{
  const h=house()
  h.send(fact())
  await vi.advanceTimersByTimeAsync(0)
  expect(h.select.mock.calls[0]?.[1]).toMatchObject({member:1,partId:'bag',gesture:'tap',hotspot:'sack'})
  expect(h.shown()).toEqual([expect.objectContaining({member:1,action:'star:wave',partReceipt:'evt',
    interactionId:'evt',packBinding:true,confirm:true,message:line.text})])
  expect(h.shown()[0].textOnly).toBeFalsy()
  h.paint({...h.shown()[0],action:'core:idle'})
  expect(h.receipt).not.toHaveBeenCalled()
  expect(h.speech.line).not.toHaveBeenCalled()
  h.paint()
  h.paint()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.receipt.mock.calls).toEqual([['playing']])
  expect(h.speech.line).toHaveBeenCalledOnce()
  expect(h.speech.line.mock.calls[0]?.slice(0,3)).toEqual([pet,'book',line])
  h.close()
})

it('displays inline text without reusing a library grant',async()=>{
  const h=house({member:1,action:'idle',line,textOnly:true,part:{...part,action:undefined,inline:true}})
  h.send(fact())
  await vi.advanceTimersByTimeAsync(0)
  expect(h.shown()[0]).toMatchObject({message:line.text,textOnly:true})
  expect(h.speech.line).not.toHaveBeenCalled()
  h.paint()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.speech.line).toHaveBeenCalledOnce()
  expect(h.speech.line.mock.calls[0]?.slice(0,4)).toEqual([pet,undefined,line,undefined])
  h.close()
})

it('never presents a blocked, mismatched, stale or cross-library answer',async()=>{
  for(const invalid of [{part:{...part,blocked:true}},{part:{...part,gesture:'hold' as const}},
    {part:{...part,partId:'tail'}},{member:0},{libraryId:'another'},{part:{...part,inline:true}}]){
    const h=house({member:1,action:'idle',line,libraryId:'book',part,...invalid})
    h.send(fact())
    await vi.advanceTimersByTimeAsync(0)
    expect(h.shown()).toEqual([])
    expect(h.receipt.mock.calls).toEqual([['cancelled']])
    expect(h.speech.line).not.toHaveBeenCalled()
    h.close()
  }
})

it('waits for the accepted prop question to release its lock without renewing expired facts',async()=>{
  for (const ms of [50,1500]){
    const h=house({member:1,action:'idle',line,libraryId:'book',part:{...part,gesture:'prop'}})
    h.send({type:'state',blocked:true,hardBlocked:true})
    h.send({...fact(),gesture:'prop'})
    await vi.advanceTimersByTimeAsync(ms)
    expect(h.select).not.toHaveBeenCalled()
    h.send({type:'state',blocked:false,hardBlocked:false})
    await vi.advanceTimersByTimeAsync(0)
    expect(h.shown()).toHaveLength(ms===50?1:0)
    h.close()
  }
})

const drop=()=>({...fact('drop'),gesture:'release'})
const landing=()=>({type:'gesture',scene:'land',stage:'land',eventId:'land',member:1,
  at:Date.now(),expires:Date.now()+3000,sessionId:'lift-session',afterRelease:'drop'})
const reply={member:1,part:{...part,gesture:'release' as const},action:'idle',line,libraryId:'book'}
const generic={member:1,action:'happy',line:{...line,text:'已着陆'},libraryId:'book'}

it.each([0,50])('preserves the selected release on immediate placement (decision takes %ims)',async delay=>{
  const h=house(generic)
  const release=vi.fn(async()=>true)
  h.select.mockImplementationOnce(async()=>{
    await new Promise(resolve=>setTimeout(resolve,delay))
    return {ticket:{single:reply},receipt:release}
  })
  h.send(drop())
  h.send(landing())
  await vi.advanceTimersByTimeAsync(delay)
  expect(h.select.mock.calls.map(([e])=>e.name)).toEqual(['pet.interaction','pet.land'])
  const details=h.select.mock.calls[1]![1]
  expect(details).toMatchObject({scene:'land',member:1,sessionId:'lift-session'})
  expect(details).not.toHaveProperty('afterRelease')
  expect(h.shown()).toEqual([expect.objectContaining({partReceipt:'drop',member:1,message:line.text})])
  expect(h.receipt.mock.calls).toEqual([['cancelled']])
  expect(release).not.toHaveBeenCalled()
  h.paint()
  h.paint()
  await vi.advanceTimersByTimeAsync(0)
  expect(release.mock.calls).toEqual([['playing']])
  expect(h.speech.line).toHaveBeenCalledOnce()
  h.close()
})

it.each(['missing','disabled','expired'])('keeps ordinary landing when the release is %s',async reason=>{
  const h=house(generic)
  const release=vi.fn(async()=>true)
  h.select.mockImplementationOnce(async()=>{
    if (reason==='missing') return
    if (reason==='expired') await new Promise(resolve=>setTimeout(resolve,1201))
    return {ticket:{single:{...reply,part:{...reply.part,blocked:reason==='disabled'}}},receipt:release}
  })
  h.send(drop())
  h.send(landing())
  await vi.advanceTimersByTimeAsync(1201)
  expect(h.shown()).toEqual([expect.objectContaining({landingEventId:'land',message:generic.line.text})])
  expect(release).not.toHaveBeenCalledWith('playing')
  h.paint()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.receipt.mock.calls).toEqual([['playing']])
  h.close()
})

it.each(['stop','blocked','revision','permission','close','new-input','expired'])(
  'does not revive the delayed release or its landing after %s',async reason=>{
    const h=house()
    const release=vi.fn(async()=>true)
    h.select.mockImplementationOnce(async()=>{
      await new Promise(resolve=>setTimeout(resolve,reason==='expired'?3100:10))
      return {ticket:{single:reply},receipt:release}
    })
    h.send(drop())
    h.send(landing())
    if (reason==='stop') h.send({type:'stop'})
    if (reason==='blocked') h.send({type:'state',blocked:true,hardBlocked:true})
    if (reason==='revision') h.host.configure(h.playback,[{...h.target,pet:{...pet,revision:pet.revision+1}}])
    if (reason==='permission') h.host.configure(h.playback,[{...h.target,libraryId:undefined}])
    if (reason==='close') h.host.configure(h.playback,[])
    if (reason==='new-input') h.send({...fact('new'),round:4})
    await vi.advanceTimersByTimeAsync(3110)
    expect(h.shown().map(v=>v.partReceipt)).toEqual(reason==='new-input'?['new']:[])
    expect(h.select.mock.calls.some(([e])=>e.name==='pet.land')).toBe(false)
    expect(release.mock.calls).toEqual([['cancelled']])
    expect(h.speech.line).not.toHaveBeenCalled()
    h.close()
  })

it.each(['different-id','other-member','unpaired'])('does not extend a release to %s landing',async kind=>{
  const h=house(generic)
  const release=vi.fn(async()=>true)
  const member=kind==='other-member'?0:1
  h.select.mockResolvedValueOnce({ticket:{single:reply},receipt:release})
    .mockResolvedValueOnce({ticket:{single:{...generic,member}},receipt:h.receipt})
  h.send(drop())
  h.send({...landing(),member,afterRelease:member===0?'drop':kind==='unpaired'?undefined:'forged'})
  await vi.advanceTimersByTimeAsync(0)
  expect(h.shown()).toEqual([expect.objectContaining({member,landingEventId:'land'})])
  expect(release.mock.calls).toEqual([['cancelled']])
  h.close()
})

it('does not split a paired landing when the next contact is rejected',async()=>{
  const h=house(generic)
  h.select.mockImplementationOnce(async()=>{
    await new Promise(resolve=>setTimeout(resolve,20))
    return {ticket:{single:reply},receipt:h.receipt}
  }).mockResolvedValueOnce(undefined)
  h.send(drop())
  h.send(landing())
  h.send({...fact('new'),round:4})
  await vi.advanceTimersByTimeAsync(20)
  expect(h.shown().map(v=>v.partReceipt)).toEqual(['drop'])
  expect(h.select.mock.calls.filter(([e])=>e.name==='pet.land')).toHaveLength(1)
  h.close()
})

it('does not pair an old release even when its painted caption is still visible',async()=>{
  const h=house(generic)
  h.select.mockResolvedValueOnce({ticket:{single:reply},receipt:h.receipt})
  h.send(drop())
  await vi.advanceTimersByTimeAsync(0)
  h.paint()
  await vi.advanceTimersByTimeAsync(1201)
  h.send(landing())
  await vi.advanceTimersByTimeAsync(0)
  expect(h.shown().at(-1)).toMatchObject({landingEventId:'land'})
  h.close()
})

it.each([true,false])('only a resolved landing sequence takes priority (resolved %s)',async resolved=>{
  const h=house({...generic,action:'book/picnic:bite'})
  const lineAction=vi.fn<NonNullable<Playback['lineAction']>>(async()=>resolved?{
    actionId:'picnic:bite',sourceId:'book',beats:[{at:0,action:'core:idle'}],duration:500,substitute:false,
  }:undefined)
  h.host.configure({...h.playback,lineAction},[h.target])
  const release=vi.fn(async()=>true)
  h.select.mockResolvedValueOnce({ticket:{single:reply},receipt:release})
  h.send(drop())
  h.send(landing())
  await vi.advanceTimersByTimeAsync(0)
  expect(lineAction).toHaveBeenCalledOnce()
  expect(h.shown().at(-1)).toMatchObject(resolved?{sourceId:'book',message:generic.line.text}:{partReceipt:'drop'})
  h.paint()
  await vi.advanceTimersByTimeAsync(0)
  expect(release.mock.calls).toEqual([[resolved?'cancelled':'playing']])
  expect(h.speech.line).toHaveBeenCalledOnce()
  h.close()
})
