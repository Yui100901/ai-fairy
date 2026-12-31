import { expect, test } from 'vitest'
import { batch, exportScenario, firstDifference, parseScenario, replay, sampleRecipe, scenario, step } from './timeline'

const recipe=sampleRecipe()

test('paper ball replays identically by virtual step and single-factor contrast changes the appraisal',()=>{
  const input=scenario('ball')
  const first=replay(recipe,input)
  const last=replay(recipe,input,{until:2})
  expect(last.frames).toEqual(first.frames.slice(0,2))
  expect(first.frames[0]?.detail?.state.emotion.fear).toBeCloseTo(50.7)
  expect(first.cast.A!.state.emotion.fear).toBeLessThan(15)
  expect(first.frames[1]?.detail?.decision.chosen).toBeTruthy()
  const right=replay(recipe,input,{contrast:{field:'courage',value:90}})
  expect(firstDifference(first.frames,right.frames)).toBe(0)
  expect(first.frames[1]?.detail?.decision.draw).toEqual(right.frames[1]?.detail?.decision.draw)
  const short=replay(recipe,input,{contrast:{field:'halfLifeMs',value:5000}})
  expect(firstDifference(first.frames,short.frames)).toBe(1)
  expect(replay(recipe,input).frames).toEqual(first.frames)
})

test('each confirmed poke passes through the touch gate and soothing reuses the round',()=>{
  const {frames}=replay(recipe,scenario('poke'))
  expect(frames[5]?.touch?.locked).toBe(false)
  expect(frames[6]?.touch).toMatchObject({locked:true,count:7,anger:.85})
  expect(frames[7]?.touch?.mood).toBe('soothed')
  expect(frames[7]!.detail!.state.emotion.anger).toBeLessThan(frames[6]!.detail!.state.emotion.anger)
})

test('interrupted work and relay keep cancellation distinct from confirmed social receipts',()=>{
  const work=replay(recipe,scenario('work'))
  expect(work.frames[0]?.status).toBe('work-takeover')
  expect(work.cast.A!.state.history[0]?.status).toBe('cancelled')
  const relay=replay(recipe,scenario('relay'))
  expect(relay.cast.A!.trust.B).toBe(1)
  expect(relay.cast.B!.trust.A).toBe(2)
  expect(relay.cast.C!.trust.B).toBeUndefined()
  expect(relay.frames[1]?.status).toBe('interrupt')
  expect(relay.cast.C!.state.recent).toHaveLength(0)
  const comfort=scenario('comfort')
  expect(replay(recipe,comfort).frames[1]?.observation?.reason).toBe('eligible')
  expect(replay(recipe,comfort,{contrast:{field:'trust',value:0}}).frames[1]?.observation?.reason).toBe('refused')
})

test('one hundred samples respect zero, never touch a host or mutate initial state',()=>{
  const initial=replay(recipe,scenario('blank')).cast.A!.state
  const base=structuredClone(initial)
  const config={...recipe,intents:recipe.intents!.map((row,i)=>i===0?{...row,fixedWeight:0}:row)}
  for(const continuous of [true,false]){
    const result=batch(config,initial,111,continuous)
    expect(result.counts).toEqual({total:100,eligible:100,quiet:0,selected:100,started:100,completed:100,interrupted:0})
    expect(result.rows.map(([id])=>id)).not.toContain('observe')
    expect(batch(config,initial,111,continuous)).toEqual(result)
    expect(initial).toEqual(base)
  }
})

test('synthetic replay rebuilds only allow-listed fields and rejects stale versions',()=>{
  const input=scenario('comfort')
  const exported=exportScenario({...input,...{auth:'private'},steps:[...input.steps,{...step('pet.idle'),...{id:'private'}}]})
  expect(exported).not.toContain('private')
  const restored=parseScenario(exported)
  expect(replay(recipe,restored).frames.slice(0,2)).toEqual(replay(recipe,input).frames)
  expect(()=>replay(recipe,{...restored,revision:99})).toThrow(/版本/)
  expect(()=>parseScenario(JSON.stringify({...input,size:1}))).toThrow()
  expect(()=>parseScenario(JSON.stringify({...input,steps:Array(65).fill(step('pet.idle'))}))).toThrow()
})
