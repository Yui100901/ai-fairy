import { expect, it } from 'vitest'
import { decide, nextThresholdMs, receipt } from './engine'
import { projectRuntime, type MindSnapshot } from './live'
import type { PsychologyModule } from './config'
import { builtinPresets } from './presets'

const module: PsychologyModule = {...builtinPresets[0]!.module, needs:{
  rest:{initial:20,perMinute:2,enter:70,exit:35,recoveryPerMinute:5,recovery:50,intents:['rest']},
  social:{initial:5,perMinute:1}, food:{initial:10,perMinute:.5}, attention:{enabled:false},
},traits:{extraversion:50}}
const minute = 60_000
const initial: MindSnapshot = {now:25*minute,revision:1,version:0,state:null,traces:[],
  transitions:[{at:0,activity:'awake'}]}

it('只按可见清醒的实际区间累积，切片、反复读取和跨日暂停没有补算', () => {
  const awake = projectRuntime(initial,module,'a')
  expect(awake.needs.rest).toBe(70)
  expect(awake.urgent).toContain('rest')
  expect(awake.needs.attention).toBeUndefined()
  const sleep = {at:25*minute,activity:'sleep' as const}
  const offline = {at:30*minute,activity:'offline' as const}
  const resumed = {at:2*24*60*minute,activity:'awake' as const}
  const later = {...initial,now:resumed.at,transitions:[...initial.transitions!,sleep,offline,resumed]}
  const result = projectRuntime(later,module,'a')
  expect(result.needs).toEqual({rest:45,social:30,food:22.5})
  expect(result.urgent).toContain('rest')
  expect(projectRuntime({...later,state:awake},module,'a').needs).toEqual(result.needs)
  expect(nextThresholdMs(result,module,'rest','sleep')).toBe(2*minute)
  expect(projectRuntime({...initial,now:0},module,'b').needs.rest).toBe(20)
})

it('未起播不恢复，短暂起播被中断只记实际时长，正常完成不双计', () => {
  const state = projectRuntime(initial,module,'a')
  const ticket = decide(state,module,'pet.idle',{random:()=>0,chance:1,eligible:i=>i.id==='rest'?undefined:'disabled'})
  const start = receipt(state,module,ticket,state.at,'playing')
  const half = projectRuntime({...initial,state:start,now:start.at+30_000},module,'a')
  expect(half.needs.rest).toBe(67.5)
  const stopped = receipt(half,module,ticket,half.at,'cancelled')
  expect(stopped.needs.rest).toBe(67.5)
  const end = receipt(half,module,ticket,half.at,'completed')
  expect(end.needs.rest).toBe(67.5)
  expect(receipt(end,module,ticket,half.at,'completed')).toBe(end)
  expect(receipt(state,module,ticket,state.at,'cancelled')).toBe(state)
})
