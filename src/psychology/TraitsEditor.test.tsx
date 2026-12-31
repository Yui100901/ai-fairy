// @vitest-environment jsdom
import { afterEach, test, expect, vi } from 'vitest'
import { cleanup, fireEvent, screen, render, waitFor } from '@testing-library/react'
import { PsychologyPanel } from '../profiles/PsychologyPanel'
import { defaults } from '../profiles/model'
import { applyTemplate, asPreset, builtinPresets, suggest } from './presets'
import { emptySnapshot, readPsychology } from './repository'
import { validateModule } from './validation'
afterEach(cleanup)
test('built-ins, template snapshots, locked fields and local policy isolation',()=>{
  expect(builtinPresets).toHaveLength(9)
  for(const x of builtinPresets)expect(validateModule(x.module)).toEqual([])
  for(const name of ['calm','playful','shy','brave'] as const)expect(suggest(name).module.id).toBe(name)
  const old=applyTemplate({...emptySnapshot(),enabled:true},suggest('shy'))
  old.local={traits:{courage:0},locked:['courage','sensitivity'],overrides:{anger:{mode:'off'}}}
  const next=applyTemplate(old,suggest('brave'))
  expect(next.local.traits).toMatchObject({courage:0,sensitivity:90})
  expect(next.local.overrides?.anger?.mode).toBe('off')
  const copy=asPreset(next,'独立','new')
  const a=applyTemplate(emptySnapshot(),copy),b=applyTemplate(emptySnapshot(),copy)
  copy.module.traits!.sensitivity=0
  a.local.traits={sensitivity:50}
  expect(b.module?.traits?.sensitivity).toBe(90)
  expect(b.local).toEqual({sourceName:'独立',traits:{}})
})
test('preview, undo, lock and save only the selected original',async()=>{
  const pet={...defaults().pets[0]!,id:'traits-test'}
  const busy=vi.fn(),dirty=vi.fn()
  render(<PsychologyPanel mode="traits" visible pet={pet} onBusy={busy} onDirty={dirty} temperament="shy"/>)
  const button=(s:string)=>fireEvent.click(screen.getByText(s,{selector:'button'}))
  const courage=await screen.findByLabelText('勇敢') as HTMLInputElement
  expect(courage.value).toBe('10')
  button('勇敢仗义')
  expect(courage.value).toBe('10')
  button('应用到草稿')
  expect(courage.value).toBe('90')
  button('撤销调整')
  expect(courage.value).toBe('10')
  fireEvent.click(screen.getByLabelText('锁定勇敢'))
  expect((screen.getByText('随机未锁定维度') as HTMLButtonElement).disabled).toBe(true)
  expect(courage.value).toBe('10')
  fireEvent.click(screen.getByLabelText('启用心理系统'))
  expect(dirty).toHaveBeenLastCalledWith(true)
  button('保存本只心理设置')
  // The save promise clears busy before React commits the clean draft effect.
  await waitFor(()=>{
    expect(busy).toHaveBeenLastCalledWith(false)
    expect(dirty).toHaveBeenLastCalledWith(false)
  })
  expect(await readPsychology(pet.id)).toMatchObject({revision:1,enabled:true,local:{locked:['courage']}})
})

test('本只空闲上限允许零与跨日时段，停用配方时仍可编辑，模板不带出',async()=>{
  const pet={...defaults().pets[0]!,id:'idle-policy-test'}
  const busy=vi.fn()
  render(<PsychologyPanel mode="traits" visible pet={pet} onBusy={busy} onDirty={vi.fn()} temperament="shy"/>)
  const window=await screen.findByLabelText('限制空闲时段')
  const limit=screen.getByLabelText('限制每日主动次数')
  fireEvent.click(window)
  fireEvent.click(limit)
  fireEvent.change(screen.getByLabelText('开始时间'),{target:{value:'22:00'}})
  fireEvent.change(screen.getByLabelText('结束时间'),{target:{value:'02:20'}})
  fireEvent.change(screen.getByLabelText(/每天最多/),{target:{value:'0'}})
  const save=async()=>{
    fireEvent.click(screen.getByText('保存本只心理设置',{selector:'button'}))
    await waitFor(()=>expect(busy).toHaveBeenLastCalledWith(false))
    return readPsychology(pet.id)
  }
  const snapshot=await save()
  const idlePolicy={window:{startMinute:1320,endMinute:140},maxPerDay:0}
  expect(snapshot).toMatchObject({revision:1,enabled:false,local:{idlePolicy}})
  expect(applyTemplate(snapshot,suggest('calm')).local.idlePolicy).toEqual(idlePolicy)
  expect(asPreset(snapshot,'副本','copy').module).not.toHaveProperty('idlePolicy')
  fireEvent.click(screen.getByLabelText('限制空闲时段'))
  fireEvent.click(screen.getByLabelText('限制每日主动次数'))
  expect((await save()).local).not.toHaveProperty('idlePolicy')
})
