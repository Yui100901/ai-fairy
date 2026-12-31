import { traitKeys, type PsychologyModule, type Traits, type Trait } from './config'
import type { Preferences } from '../social/model'
import type { Preset, Snapshot } from './repository'
import { standardAppraisal } from './engine/feelings'
import { resolvePsychology } from './resolve'

export const traitNames = {
  extraversion:'外向',courage:'勇敢',curiosity:'好奇',friendliness:'友善',activity:'活泼',
  sensitivity:'敏感',attachment:'依赖',mischief:'调皮',
}
export const emotionNames = {
  joy:'开心',sadness:'悲伤',anger:'生气',fear:'恐惧',surprise:'惊讶',curiosity:'好奇',
  affection:'喜爱',jealousy:'嫉妒',embarrassment:'害羞',boredom:'无聊',
}
const templates = [
  ['calm','沉稳',45,65,45,65,40,35,35,20],
  ['quiet','安静陪伴',30,50,45,80,25,45,65,10],
  ['playful','活泼互动',90,75,90,80,95,40,60,75],
  ['shy','胆小慢热',20,10,55,85,30,90,85,10],
  ['brave','勇敢仗义',65,90,60,90,60,45,45,25],
  ['close','黏人',70,45,50,90,55,70,95,25],
  ['fiery','暴躁',60,70,55,20,80,95,40,55],
  ['kind','温柔',65,55,50,100,40,75,60,10],
  ['impish','调皮',85,90,95,55,95,35,40,100],
] as const

function baseRecipe(id:string,traits:Traits):PsychologyModule {
  const actions = ['core:thinking','core:playing','core:sleep'] as const
  return {
    format:'ai-fairy-psychology',version:1,id,revision:1,traits,
    dependencies:[{sourceId:'builtin',major:1,actions:[...actions]}],
    appraisal: standardAppraisal(),
    needs:{
      rest:{enabled:true,initial:20,perMinute:2,cost:4,recoveryPerMinute:4,enter:70,exit:35,intents:['rest']},
      play:{initial:15,perMinute:1.5,recovery:45,intents:['play'],cooldownMs:60000},
      social:{initial:10,perMinute:1,intents:[]},
      attention:{initial:20,perMinute:1,intents:[]},
      exploration:{initial:20,perMinute:1,recovery:45,intents:['observe']},
      safety:{initial:10,perMinute:0,recovery:35,intents:['observe']},
      food:{enabled:false,initial:0,perMinute:1,intents:[]},
    },
    intents:[
      {id:'observe',on:'pet.idle',weight:1,expression:'watch',score:[
        {field:'emotion.fear',points:[[0,0],[100,4]]},
        {field:'traits.curiosity',points:[[0,-.5],[100,.5]]},
      ]},
      {id:'play',on:'pet.idle',weight:1,expression:'play',score:[
        {field:'emotion.fear',points:[[0,2],[100,0]]},
        {field:'traits.activity',points:[[0,-1],[100,1]]},
      ]},
      {id:'rest',on:'pet.idle',weight:1,expression:'rest',score:[
        {field:'traits.activity',points:[[0,1.4],[100,-1.4]]},
        {field:'mood.arousal',points:[[0,.5],[100,-1]]},
      ]},
    ],
    expressions:actions.map((actionId,i)=>({id:['watch','play','rest'][i]!,
      variants:[{sourceId:'builtin',actionId,weight:1,allowFallback:false}]})),
  }
}
export const builtinPresets:Preset[] = templates.map(([id,name,...values])=>({
  name,module:baseRecipe(id,Object.fromEntries(traitKeys.map((k,i)=>[k,values[i]])) as Traits),
}))

export function suggest(previous:Preferences['temperament']='calm') {
  return structuredClone(builtinPresets.find(p=>p.module.id===previous)??builtinPresets[0]!)
}
export function applyTemplate(previous:Snapshot, preset:Preset, keepTraits=false):Snapshot {
  const local={...previous.local,sourceName:preset.name}
  if(!keepTraits) {
    const locked:Partial<Traits>={}
    for(const key of local.locked??[]) locked[key]=local.traits?.[key]??previous.module?.traits?.[key]??50
    local.traits=locked
  }
  return {...previous,module:structuredClone(preset.module),local}
}
export function roll(seed:number, locked:readonly Trait[], current:Traits) {
  let number=seed>>>0
  const next={...current}
  for (const key of traitKeys) {
    number=(Math.imul(number,1664525)+1013904223)>>>0
    if(!locked.includes(key)) next[key]=Math.floor(number/4294967296*101)
  }
  return next
}
export function asPreset(snapshot:Snapshot,name:string,id:string):Preset {
  const value=resolvePsychology({...snapshot,enabled:true}, {})
  if(!value) throw Error('请先选择有效性格')
  const module=structuredClone(snapshot.module!)
  module.id=id
  module.revision=1
  module.traits=value.module.traits
  return {name:name.trim(),module}
}
