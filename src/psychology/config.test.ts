import {describe, expect, it} from 'vitest'
import vectors from '../../tests/fixtures/psychology-validation.json'
import slow from '../../schemas/psychology/slow-warmup.json'
import comfort from '../../schemas/psychology/comfort.json'
import { validateModule, validateLocal, parseRecipe } from './validation'
import { emptySnapshot, readPsychology, savePsychology, readShelf, saveShelf } from './repository'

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
  it('按当前原件的经历角色筛选，不允许用名字查询',()=>{
    for(const memoryRole of ['initiator','responder','observer']){
      expect(validateModule({...slow,relationship:{memoryRole}})).toEqual([])
    }
    expect(validateModule({...slow,relationship:{memoryRole:'actor-name'}})[0]?.path).toBe('$.relationship.memoryRole')
  })
  it('按原件存储副本，拒绝过期草稿和损坏模块',async()=>{
    const module=parseRecipe(JSON.stringify(slow))
    const first=await savePsychology('a',{...emptySnapshot(),enabled:true,module,local:{traits:{courage:0}}})
    await expect(savePsychology('a',emptySnapshot())).rejects.toThrow('冲突')
    await expect(savePsychology('a',{...first,module:{...module,revision:-1}})).rejects.toThrow()
    module.id='changed'
    expect((await readPsychology('a')).module?.id).toBe(slow.id)
    expect(first.local.traits?.courage).toBe(0)
    expect((await readPsychology('b')).enabled).toBe(false)
    const shelf=await saveShelf({revision:0,presets:[{name:'初始',module}]})
    await expect(saveShelf({...shelf,presets:[...shelf.presets,...shelf.presets]})).rejects.toThrow()
    expect(await readShelf()).toEqual(shelf)
  })
})
