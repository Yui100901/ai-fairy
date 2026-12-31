import {expect,it} from 'vitest'
import {parseRecipe} from '../validation'
import {samples} from './recipes'
import {rebind} from './Dependencies'
import {readShelf,saveShelf} from '../repository'
import {builtinSnapshot} from '../../appearance/catalog'

it('switches by source and major, keeps independent copies and rejects cross-template revisions',async()=>{
  const original=samples[0]!.module
  expect(()=>rebind(original,'builtin','another',2)).toThrow('主版本')
  const moved=rebind(original,'builtin','another',1)
  expect(moved.expressions?.[0]?.variants[0]?.sourceId).toBe('another')
  expect(parseRecipe(JSON.stringify(rebind(moved,'another','builtin',1)))).toEqual(original)
  const saved=await saveShelf({revision:0,presets:[{name:'试用',module:{...moved,revision:2},history:[original]}]})
  await expect(saveShelf({...saved,presets:[{name:'试用',module:moved,history:[samples[1]!.module]}]})).rejects.toThrow()
  expect(await readShelf()).toEqual(saved)
  const rollback=saved.presets[0]!.history![0]!
  const result=await saveShelf({...saved,presets:[{name:'试用',module:{...rollback,revision:3},history:[moved]}]})
  expect(result.presets[0]?.module.expressions).toEqual(original.expressions)
})
it('all single-actor fixture variants are in the real built-in catalog',()=>{
  const {items}=builtinSnapshot({slots:1,entry:'rule'})
  for(const {module} of samples.slice(0,3))for(const group of module.expressions??[])for(const v of group.variants)
    expect(items.find(row=>row.actionId===v.actionId&&row.sourceId===v.sourceId)).toBeTruthy()
})
