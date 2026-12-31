import { afterEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { defaults } from '../profiles/model'
import { acknowledge, loadMind, stimulate, type Plan } from './bridge'

vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true,invoke:vi.fn()}))
afterEach(()=>vi.resetAllMocks())

test('a cached opening sends one fact and two receipts without private state or duplicate reads',async()=>{
  const pet=defaults().pets[0]!
  const plan:Plan={kind:'pet.idle',decisionId:'d:1:1:1',version:1,revision:1,catalogRevision:3,reason:'selected',
    chosen:{intentId:'play',target:{sourceId:'builtin',actionId:'core:playing'},
      variant:{sourceId:'builtin',actionId:'core:playing',weight:1,allowFallback:false}}}
  const rpc=vi.mocked(invoke)
  rpc.mockResolvedValueOnce({revision:1,catalogRevision:3,enabled:true})
  await loadMind(pet)
  rpc.mockClear()
  rpc.mockResolvedValueOnce(plan).mockResolvedValueOnce(true).mockResolvedValueOnce(true)
  const offered=await stimulate(pet,'pet.idle','event-1')
  expect(await acknowledge(pet,offered!,'playing')).toBe(true)
  expect(await acknowledge(pet,offered!,'completed')).toBe(true)
  expect(rpc.mock.calls.map(([command])=>command)).toEqual(['report_psychology_fact','acknowledge_psychology','acknowledge_psychology'])
  const payload=rpc.mock.calls.map(([,args])=>JSON.stringify(args))
  for (const body of payload) expect(body).not.toMatch(/"(module|state|local|trace|seed|reward|relationship|experiences|subject)"/)
  const bytes=(raw:string)=>new TextEncoder().encode(raw).length
  const requests=payload.map(bytes),responses=[plan,true,true].map(v=>bytes(JSON.stringify(v)))
  console.info('psychology IPC JSON UTF-8', {requests,responses})
  for(const size of [...requests,...responses])expect(size).toBeLessThan(512)
})

test('a social fact only carries the pending signal ID and rejection never triggers a redraw',async()=>{
  const pet=defaults().pets[0]!
  const rpc=vi.mocked(invoke)
  rpc.mockResolvedValueOnce({revision:2,catalogRevision:5,enabled:true})
  await loadMind(pet)
  rpc.mockClear()
  rpc.mockRejectedValueOnce(Error('expired'))
  expect(await stimulate(pet,'social.encounter','signal-9')).toBeUndefined()
  expect(rpc.mock.calls).toEqual([['report_psychology_fact',{id:pet.id,visualRevision:pet.revision,revision:2,catalogRevision:5,
    kind:'social.encounter',eventId:'signal-9',detail:{}}]])
  expect(await stimulate({...pet,revision:pet.revision+1},'social.encounter','signal-9')).toBeUndefined()
  expect(rpc).toHaveBeenCalledTimes(1)
})
