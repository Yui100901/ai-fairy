import {describe, expect, it} from 'vitest'
import vectors from '../../tests/fixtures/psychology-validation.json'
import slow from '../../schemas/psychology/slow-warmup.json'
import comfort from '../../schemas/psychology/comfort.json'
import { validateModule, validateLocal, parseRecipe } from './validation'
import { emptySnapshot, readPsychology, savePsychology, readShelf, saveShelf } from './repository'
import { resolvePsychology, resolveSetting } from './resolve'

describe('公开心理配方与原件设置',()=>{
  it.each(vectors)('与原生层共用校验向量 %#',({scope,input,path})=>{
    const problems = scope==='local'?validateLocal(input):validateModule(input)
    expect(problems[0]?.path??null).toBe(path)
  })
  it('校验创作示例、非有限数、循环和公开边界',()=>{
    for(const fixture of [slow,comfort]) expect(parseRecipe(JSON.stringify(fixture))).toEqual(fixture)
    expect(validateModule({...slow,traits:{courage:Infinity}})).toHaveLength(1)
    const invalid:Record<string,unknown>={...slow}
    invalid.self=invalid
    expect(validateModule(invalid)[0]?.path).toBe('$')
    for(const k of ['account','local','permissions','memory','tracking','enabled','url']) {
      expect(validateModule({...slow,[k]:true})[0]?.path).toBe('$.'+k)
    }
  })
  it('区分固定数值、关闭、继承和相对修正',()=>{
    expect(resolveSetting('chance',0.3,0.7,{mode:'relative',value:2},{mode:'fixed',value:0.4}).value).toBe(0.4)
    expect(resolveSetting('chance',0.3,0.7,{mode:'relative',value:2}).value).toBe(1)
    expect(resolveSetting('chance',0.3,0).value).toBe(0)
    expect(resolveSetting('idleRate',1,2,{mode:'off'}).value).toBe(0)
    expect(resolveSetting('idleRate',1,2).steps.at(-1)?.source).toBe('模板')
  })
  it('按原件存储副本，拒绝过期草稿和损坏模块',async()=>{
    const module=parseRecipe(JSON.stringify(slow))
    const first=await savePsychology('a',{...emptySnapshot(),enabled:true,module,local:{traits:{courage:0}}})
    await expect(savePsychology('a',emptySnapshot())).rejects.toThrow('冲突')
    await expect(savePsychology('a',{...first,module:{...module,revision:-1}})).rejects.toThrow()
    module.id='changed'
    expect((await readPsychology('a')).module?.id).toBe(slow.id)
    expect(resolvePsychology(first)?.module.traits.courage).toBe(0)
    expect(resolvePsychology(await readPsychology('b'))).toBeUndefined()
    expect(resolvePsychology({...first,problem:'bad'})).toBeUndefined()
    const shelf=await saveShelf({revision:0,presets:[{name:'初始',module}]})
    await expect(saveShelf({...shelf,presets:[...shelf.presets,...shelf.presets]})).rejects.toThrow()
    expect(await readShelf()).toEqual(shelf)
  })
})
