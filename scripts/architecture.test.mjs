import { test } from 'node:test'
import assert from 'node:assert/strict'
import { check, registered } from './check-architecture.mjs'

const bridge = 'src/psychology/repository.ts'
const commands = registered('tauri::generate_handler![life::read_psychology, // write_mind\n ]')
const ok = (file,src) => assert.deepEqual(check(file,src,commands),[])
const bad = (file,src) => assert.ok(check(file,src,commands).length>0,src)
test('form, visual effects, types, fixture and declared bridge stay available',()=>{
  ok(bridge,"invoke('read_psychology',{id})")
  ok('src/pet/frame.ts',"import type { Mind } from '../psychology/engine'; const hue=Math.random()")
  ok('src/psychology/example.test.ts',"invoke('write_mind', {mind})")
})
test('private engine, runtime writes, wrong caller, extra fields and stale registrations fail',()=>{
  bad('src/pet/x.ts',"export * from '../psychology/engine/decision'")
  bad('src/pet/x.ts',"import('../psychology/resolve')")
  bad('src/psychology/engine/model.ts','export const score=()=>3')
  bad('src/pet/x.ts',"const command='commit_mind_state'")
  bad('src/pet/x.ts',"invoke('read_psychology',{id})")
  bad(bridge,"import {invoke as call} from '@tauri-apps/api/core'; call('read_psychology',{id, ...payload})")
  bad(bridge,"invoke('read_psychology',{id, state})")
  bad(bridge,"invoke('my_psychology')")
  bad(bridge,"invoke(command, {mind})")
  assert.ok(!commands.has('write_mind'))
})
