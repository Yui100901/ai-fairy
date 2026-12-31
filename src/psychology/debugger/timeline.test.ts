import { expect, test } from 'vitest'
import { exportScenario, feedbackRecipe, parseScenario, sampleRecipe, scenario, step } from './timeline'
import { validateModule } from '../validation'

test('a portable replay contains only allow-listed synthetic values',()=>{
  const input=scenario('comfort')
  const exported=exportScenario({...input,...{auth:'private'},steps:[...input.steps,{...step('pet.idle'),...{id:'private'}}]})
  expect(exported).not.toContain('private')
  expect(parseScenario(exported)).toEqual({...input,steps:[...input.steps,step('pet.idle')]})
  const soothe={...step('touch.soothe.confirmed',15000,'B','A'),targeted:true}
  const script={...input,steps:[...input.steps,soothe]}
  expect(parseScenario(exportScenario(script))).toEqual(script)
})

test('rejects incompatible engines, unavailable roles, malformed values and steps over budget',()=>{
  const input=scenario('comfort')
  for (const patch of [
    {initial:{A:{comfort:'true'}}},{draw:1},{draw:-0.5},{fixture:'secret'},{version:1},{catalogRevision:-1},{size:1},{initial:{A:{fear:200}}},{seed:-1},
    {steps:Array(65).fill(step('pet.idle'))},{steps:[step('sim.wait',86400001)]},
    {steps:[{...step('pet.idle'),targeted:true}]},
    {size:1,steps:[{...step('touch.soothe.confirmed'),targeted:true}]},
  ]) expect(()=>parseScenario(JSON.stringify({...input,...patch}))).toThrow()
  expect(()=>parseScenario(' '.repeat(32769))).toThrow()
  expect(validateModule(sampleRecipe())).toEqual([])
})

test('the feedback example keeps the same recipe and quantile across export and import',()=>{
  const input=scenario('handoff')
  expect(validateModule(feedbackRecipe)).toEqual([])
  expect(parseScenario(exportScenario(input))).toEqual(input)
  expect(input.fixture).toEqual(feedbackRecipe.id)
  expect(input.draw).toBe(.5)
  expect(input.steps.map(s=>s.waitMs)).toEqual([0,2000,1000,90000])
})


test('the comfort example grants two separate synthetic roles and preserves revocation',()=>{
  const input=scenario('comfort')
  expect(input.initial.A?.comfort).toBeUndefined()
  expect(input.initial.B?.comfort).toBe(true)
  expect(input.initial.C?.comfort).toBe(true)
  input.initial.B!.comfort=false
  expect(parseScenario(exportScenario(input)).initial.B?.comfort).toBe(false)
  delete input.initial.B!.comfort
  const copy=parseScenario(exportScenario(input))
  expect(copy.initial.B?.comfort).toBeUndefined()
  expect(copy.initial.C?.comfort).toBe(true)
})

test('per-role capabilities only narrow the portable built-in catalog',()=>{
  const input=scenario('ball')
  input.initial={A:{actions:[]},B:{actions:['core:thinking']}}
  expect(parseScenario(exportScenario(input))).toEqual(input)
  for(const actions of [['core:unknown'],['core:idle','core:idle'],['duet:give'],['private:local']]){
    input.initial.A={actions}
    expect(()=>exportScenario(input)).toThrow('无效模拟动作')
  }
})
