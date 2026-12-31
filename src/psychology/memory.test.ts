import { afterEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { defaults } from '../profiles/model'
import type { PsychologyModule } from './config'
import type { Recent } from './engine'
import { stimulate } from './live'

vi.mock('@tauri-apps/api/core', () => ({isTauri:()=>true,invoke:vi.fn()}))
vi.mock('@tauri-apps/api/window', () => ({getCurrentWindow:()=>({label:'pet'})}))
vi.mock('./repository', () => ({myPsychology:async()=>({enabled:true,module:recipe,revision:1,local:{tracking:true}})}))

const recipe:PsychologyModule={
  id:'test',format:'ai-fairy-psychology',version:1,revision:1,
  relationship:{windowMs:2000,cap:60},
  appraisal:[{id:'recall',on:'social.encounter',all:[{field:'memory.cooperation',gte:45}],
    effects:[{field:'emotion.joy',delta:15}]}],
}
afterEach(()=>{vi.restoreAllMocks();vi.clearAllMocks()})

test('live encounters consult only current, authorized, unexpired experiences once, without tracing IDs',async()=>{
  const pet=defaults().pets[0]!
  const unix=1_800_000_000_000
  vi.spyOn(Date,'now').mockReturnValue(unix)
  const entry: Recent={rootId:'previous',kind:'social.cooperation.completed',subject:'private-pair',
    at:unix-1000,expires:unix+5000,result:'completed',role:'responder',salience:1}
  const experiences=[entry,entry]
  const calls:unknown[]=[]
  vi.mocked(invoke).mockImplementation(async (cmd,args)=>{
    if(cmd==='my_psychology_state') return {state:null,version:0,revision:1,now:10,traces:[]}
    if(cmd==='commit_psychology_state') {calls.push(args);return}
    throw Error(cmd)
  })
  const read=(subject?:string,rootId='next')=>
    stimulate(pet,'social.encounter','test',{subject,rootId},{experiences}).then(result=>result?.state.emotion.joy)
  expect(await read(entry.subject)).toBe(15)
  const {trace}=calls[0] as {trace:{rows:{reason:string}[]}}
  expect(trace.rows.filter(row=>row.reason==='recalled')).toEqual([
    {id:'social.cooperation.completed',reason:'recalled',metrics:{contribution:50,remainingMs:1000}},
  ])
  expect(JSON.stringify(trace)).not.toContain('private-pair')
  expect(await read('unrelated')).toBe(0)
  expect(await read(entry.subject,'previous')).toBe(0)
  expect(await read()).toBe(0)
  vi.spyOn(Date,'now').mockReturnValue(unix+1001)
  expect(await read(entry.subject)).toBe(0)
})
