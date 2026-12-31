// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { act, render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { defaults } from '../profiles/model'
import { readPsychology, savePsychology, readShelf } from './repository'
import { parseRecipe } from './validation'
import { Author } from './Author'
import { changed, fromFile, inspect, json, samples } from './author/recipes'
afterEach(cleanup)
const button=(name:string)=>fireEvent.click(screen.getByText(name,{selector:'button'}))
const set=(key:string,value:string)=>fireEvent.change(screen.getByLabelText(key),{target:{value}})
const pets=defaults().pets.slice(0,2).map((pet,i)=>({...pet,id:'original-'+i,name:'同名'}))
const props={pets,visible:true,confirm:(_:string,__:string,proceed:()=>void)=>proceed(),onDirty:vi.fn(),onBusy:vi.fn()}

test('samples survive a JSON roundtrip, warn on missing assets, and never import local information',async()=>{
  for(const {module} of samples){
    expect(parseRecipe(json(module))).toEqual(module)
    expect(changed(module,structuredClone(module))).toEqual([])
    if(module.expressions?.length)expect(inspect(module,[]).warnings.length).toBeGreaterThan(0)
    expect(()=>parseRecipe(json({...module,local:{tracking:true}}))).toThrow()
  }
  await expect(fromFile({size:131073} as File)).rejects.toThrow('128 KiB')
})
test('edits curves using native controls, preserves the preview and reports invalid JSON',async()=>{
  render(<Author {...props}/>)
  const field=screen.getByLabelText('勇敢') as HTMLInputElement
  expect(field.value).toBe('20')
  set('勇敢','90')
  button('撤销')
  expect(field.value).toBe('20')
  button('重做')
  button('JSON')
  const text=screen.getByLabelText('配方 JSON') as HTMLTextAreaElement
  expect(JSON.parse(text.value).traits.courage).toBe(90)
  fireEvent.change(text,{target:{value:'{"incomplete":1}'}})
  button('校验并更新表单')
  expect(screen.getByRole('alert')).toBeTruthy()
  button('隔离试算')
  expect(screen.getByText(/仍在使用上一个有效配方/)).toBeTruthy()
  expect(screen.getByText(/未连接 Rust 心理内核/)).toBeTruthy()
  expect(screen.getByText(/浏览器可编辑语气/)).toBeTruthy()
  expect(JSON.parse(document.querySelector('pre')!.textContent!).traits.courage).toBe(90)
  expect(screen.queryByText('运行一步')).toBeNull()
  button('时间轴与对照')
  expect(screen.getByText(/仍可编辑和导出合成时间轴/)).toBeTruthy()
  fireEvent.click(screen.getByText('合成时间轴 JSON'))
  button('导出合成场景')
  const exported=(screen.getByLabelText('合成时间轴') as HTMLTextAreaElement).value
  expect(JSON.parse(exported).steps.length).toBeGreaterThan(0)
  expect(exported).not.toContain(pets[0]!.id)
  set('起点','current')
  expect(screen.queryByText('合成时间轴 JSON')).toBeNull()
  expect((await readPsychology(pets[0]!.id)).module).toBeNull()
})
test('a blank form adds and removes optional fields, persists an independent preset and targets one original',async()=>{
  render(<Author {...props}/>)
  button('新建配方')
  button('＋ 性格')
  button('＋ 勇敢')
  set('勇敢','30')
  button('发布与应用')
  set('配方名称','白昼')
  button('另存一份')
  await screen.findByText(/配方已保存/)
  expect((await readShelf()).presets.find(x=>x.name==='白昼')?.module.traits).toEqual({courage:30})
  set('配方应用对象',pets[0]!.id)
  await screen.findByText('应用到本只')
  button('应用到本只')
  await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('本只配置已保存'))
  expect(await readPsychology(pets[0]!.id)).toMatchObject({enabled:false,module:{traits:{courage:30}}})
  expect((await readPsychology(pets[1]!.id)).module).toBeNull()
})

test('an author selects the role held by this original in past partner events',()=>{
  render(<Author {...props}/>)
  button('新建配方')
  button('＋ 关系')
  button('＋ 经历中的本人角色')
  set('经历中的本人角色','responder')
  button('JSON')
  const module=JSON.parse((screen.getByLabelText('配方 JSON') as HTMLTextAreaElement).value)
  expect(module.relationship).toEqual({memoryRole:'responder'})
})

test('entering the author debugger preserves the selected original and leaves the draft unapplied',async()=>{
  render(<Author {...props}/>)
  button('心理状态调试器')
  set('调试对象',pets[1]!.id)
  expect(await screen.findByText(/原件 original-1 · 形象/)).toBeTruthy()
  button('编辑心理配置')
  expect(screen.getByLabelText<HTMLSelectElement>('配方应用对象').value).toBe(pets[1]!.id)
  expect((await readPsychology(pets[1]!.id)).module).toBeNull()
})

test.each(samples.slice(0,3))('builds $name on a blank form, saves and reopens the same public fields',async({module,name})=>{
  await act(async()=>{render(<Author {...props}/>)})
  button('新建配方')
  fireEvent.click(screen.getByText('分步搭建示例'))
  set('练习配方',String(samples.findIndex(x=>x.name===name)))
  for(const layer of ['性格与状态','事件评价','动作与表现','意图与评分'])button('添加'+layer)
  button('发布与应用')
  const title='练习 · '+name
  set('配方名称',title)
  button('另存一份')
  await screen.findByText(/配方已保存/)
  button('新建配方')
  const option=screen.getByText(title+' · v1',{selector:'option'}) as HTMLOptionElement
  set('打开配方',option.value)
  button('JSON')
  const reopened=parseRecipe(screen.getByLabelText<HTMLTextAreaElement>('配方 JSON').value)
  expect(reopened.id).not.toBe(module.id)
  expect(reopened).toEqual({...module,id:reopened.id})
},20000)

test('assisted form preserves authored fields and supports one-step undo',()=>{
  render(<Author {...props}/>)
  button('新建配方')
  button('＋ 性格')
  button('＋ 勇敢')
  set('勇敢','47')
  button('添加性格与状态')
  expect(screen.getByLabelText<HTMLInputElement>('勇敢').value).toBe('47')
  button('撤销')
  button('JSON')
  const current=JSON.parse(screen.getByLabelText<HTMLTextAreaElement>('配方 JSON').value)
  expect(current.traits).toEqual({courage:47})
  expect(current.response).toBeUndefined()
})

test('a debugger opens the selected public recipe only after discard is confirmed',async()=>{
  const id='debug-configuration'
  const pet={...pets[0]!,id}
  const saved=await savePsychology(id,{...await readPsychology(id),module:samples[1]!.module})
  const confirm=vi.fn(props.confirm)
  render(<Author {...props} pets={[pet]} confirm={confirm}/>)
  set('勇敢','91')
  button('心理状态调试器')
  set('调试对象',id)
  await screen.findByText(/原件 debug-configuration/)
  button('编辑心理配置')
  expect(confirm).toHaveBeenCalledOnce()
  await waitFor(()=>expect(document.activeElement?.id).toMatch(/^\$\.traits\./))
  button('JSON')
  expect(parseRecipe(screen.getByLabelText<HTMLTextAreaElement>('配方 JSON').value)).toEqual(saved.module)
  expect(await readPsychology(id)).toEqual(saved)
})
