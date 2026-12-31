import { isTauri, invoke } from '@tauri-apps/api/core'
import slow from '../../../schemas/psychology/slow-warmup.json'
import feedback from '../../../schemas/psychology/slow-warmup-feedback.json'
import expressive from '../../../schemas/psychology/expressive-voice.json'
import comfort from '../../../schemas/psychology/comfort.json'
import { builtinPresets } from '../presets'
import type { Preset } from '../repository'
import type { PsychologyModule } from '../config'
import type { CatalogItem } from '../../appearance/catalog'
import { parseRecipe, validateModule } from '../validation'

const gentle:PsychologyModule={
  format:'ai-fairy-psychology',version:1,id:'still-kind',revision:1,
  traits:{friendliness:90,sensitivity:85},response:{anger:{halfLifeMs:30000}},
  appraisal:[
    {id:'grumpy',on:'touch.poke.confirmed',effects:[{field:'emotion.anger',delta:45}]},
    {id:'calm',on:'touch.soothe.confirmed',effects:[{field:'emotion.anger',delta:-20},{field:'emotion.affection',delta:40}]},
  ],
  intents:[{id:'forgive',on:'touch.soothe.confirmed',weight:1,expression:'smile',
    score:[{field:'emotion.affection',points:[[0,0],[100,3]]}]}],
  expressions:[{id:'smile',variants:[{sourceId:'builtin',actionId:'core:happy',weight:1,allowFallback:false}]}],
}
const quiet=structuredClone(builtinPresets[1]!.module)
quiet.id='nap'
quiet.intents!.find(x=>x.id==='rest')!.weight=4
export const samples:Preset[]=[
  {name:'慢热小白',module:slow as PsychologyModule},
  {name:'嘴硬心软',module:gentle},
  {name:'安静陪伴 · 午睡',module:quiet},
  {name:'受惊后安慰',module:comfort as PsychologyModule},
  {name:'开心 · 两种语气',module:expressive as PsychologyModule},
  {name:'松手后观察',module:feedback as PsychologyModule},
]
export const blank=():PsychologyModule=>({format:'ai-fairy-psychology',version:1,revision:1,id:'new-'+crypto.randomUUID().slice(0,8)})
export const json=(value:unknown)=>JSON.stringify(value,null,2)
export function changed(a:unknown,b:unknown,path='$'):string[]{
  if(a===b)return []
  if(!a||!b||typeof a!=='object'||typeof b!=='object')
    return [path+'　'+describe(a)+' → '+describe(b)]
  return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(k=>changed(
    (a as Record<string,unknown>)[k],(b as Record<string,unknown>)[k],path+'.'+k))
}
function describe(x:unknown){
  return x===undefined?'继承':Array.isArray(x)?x.length+' 项':typeof x==='object'&&x?'已配置':String(x)
}
export function inspect(recipe:PsychologyModule,items:CatalogItem[]){
  const errors=validateModule(recipe),warnings:string[]=[]
  if(!errors.length) {
    for(const exp of recipe.expressions??[]) {
      if(exp.variants.every(v=>v.weight===0)) warnings.push(exp.id+' 所有权重为零，将保持安静')
      if(!recipe.intents?.some(i=>i.expression===exp.id))warnings.push(exp.id+' 没有意图引用')
      for(const v of exp.variants){
        const key=v.sourceId+'/'+v.actionId
        const item=items.find(a=>a.sourceId===v.sourceId&&a.actionId===v.actionId)
        const dep=recipe.dependencies?.find(d=>d.sourceId===v.sourceId)
        if(!item||item.reason||item.slots!==(v.slots??1)||item.kind==='rule'||(item.slots===1&&!item.entries.includes('rule')))
          warnings.push(key+' 缺失或角色、能力不匹配，将跳过')
        if((dep||v.sourceId!=='builtin')&&!dep?.actions.includes(v.actionId))warnings.push(key+' 未声明依赖，运行时禁用')
        if(v.roles&&new Set(v.roles).size!==(v.slots??1))warnings.push(key+' 角色分配不完整')
      }
    }
    for(const rule of [...recipe.intents??[],...recipe.appraisal??[]]){
      for(const c of rule.all??[]){
        if(rule.all?.some(d=>d.field===c.field&&(d.lte??100)<(c.gte??-100)))warnings.push(rule.id+' 的全部条件互斥')
        if(c.field.startsWith('relationship.')&&!rule.on.startsWith('social.'))warnings.push(rule.id+' 当前事件可能缺少伙伴数据')
      }
    }
  }
  return {errors,warnings:[...new Set(warnings)]}
}
export async function fromFile(file:File) {
  if(file.size>131072)throw Error('心理配方不能超过 128 KiB')
  return parseRecipe(await file.text())
}
export async function exportRecipe(recipe:PsychologyModule) {
  if(isTauri())return invoke<boolean>('export_psychology_recipe',{module:parseRecipe(JSON.stringify(recipe))})
  const text=JSON.stringify(parseRecipe(JSON.stringify(recipe)))
  const url=URL.createObjectURL(new Blob([text],{type:'application/json'}))
  const a=document.createElement('a')
  a.href=url;a.download='psychology.json';a.click()
  setTimeout(()=>URL.revokeObjectURL(url),2000)
  return true
}
