import { useState } from 'react'
import type { PsychologyModule } from '../config'
import { samples } from './recipes'

const lessons = [
  '受惊后先观察，等恐惧消退再玩。试着缩短恐惧的半衰期。',
  '生气时仍愿意接受安抚。试着调低摸头带来的喜爱。',
  '空闲时更喜欢小憩。试着调低休息意图的权重。',
]
const layers = [
  ['性格与状态', ['traits','response','behavior','mood','needs']],
  ['事件评价', ['appraisal']],
  ['动作与表现', ['dependencies','expressions']],
  ['意图与评分', ['intents']],
] as const

// Reuse the public samples as field groups. Each click is a single, undoable
// form edit. Never overwrite existing fields or copy identity/local permissions.
export function RecipeSteps({recipe,change}:{recipe:PsychologyModule;change:(value:PsychologyModule)=>void}) {
  const [index,choose]=useState(0)
  const example=samples[index]!.module
  return <details>
    <summary>分步搭建示例</summary>
    <label>练习配方<select value={index} onChange={e=>choose(Number(e.target.value))}>
      {samples.slice(0,lessons.length).map((x,i)=><option key={x.module.id} value={i}>{x.name}</option>)}
    </select></label>
    <p>{lessons[index]} 每步只补齐缺少的字段。现有规则和本只权限保持不变。</p>
    <div className="mind-row">
      {layers.map(([label,keys])=>{
        const missing=keys.filter(k=>example[k]!==undefined&&recipe[k]===undefined)
        return <button key={label} type="button" disabled={!missing.length} onClick={()=>{
          const additions=Object.fromEntries(missing.map(k=>[k,structuredClone(example[k])]))
          change({...recipe,...additions})
        }}>添加{label}</button>
      })}
    </div>
  </details>
}
