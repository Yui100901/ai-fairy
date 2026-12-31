import { type Behavior, limits, type Override, type Setting, traitKeys, type Traits } from './config'
import type { Snapshot } from './repository'

function bounded(key:Setting, value:number) {
  const [min,max]=limits[key]
  const result=Math.min(max,Math.max(min,value))
  return ['patience','comfort','calmMs'].includes(key)?Math.round(result):result
}
export function derived(t:Traits):Required<Behavior> {
  return {
    idleRate: 0.5+(t.activity*.8+t.extraversion*.2)/100, chance: 0.25+0.007*t.activity, temperature:1,
    patience:Math.round(21-t.sensitivity*.16),
    anger:Math.min(1,(t.sensitivity+100-t.friendliness)/200),
    cling:t.attachment/100, calmMs:20000+t.sensitivity*800,
    comfort:1+Math.round(t.sensitivity*0.03), flee:1-t.courage/100,
    escape:(1-t.attachment/100)*.6, invite:t.extraversion*.015,
  }
}
export function resolveSetting(key:Setting, base:number, template?:number, local?:Override, scene?:Override) {
  const steps=[{source:'性格曲线',value:base}]
  let value=template??base
  if (template!==undefined) steps.push({source:'模板',value})
  let off=false
  for (const [source,override] of [['本只',local],['场景',scene]] as const) {
    if (!override) continue
    if (override.mode==='off') { value=0; off=true }
    else if (override.mode==='fixed') {value=override.value!;off=false}
    else value*=override.value!
    steps.push({source:source+' · '+({off:'关闭',fixed:'固定',relative:'相对'})[override.mode],value})
  }
  const final=off?0:bounded(key,value)
  if (final!==value) steps.push({source:'范围修正',value:final})
  return {value:final,off,steps}
}
export function resolvePsychology(snapshot:Snapshot, offsets:Partial<Traits>=snapshot.local.growth==='enabled' ? snapshot.development?.offsets ?? {} : {}) {
  if (!snapshot.module || snapshot.problem || !snapshot.enabled) return
  const {module,local}=snapshot
  const traits=Object.fromEntries(traitKeys.map(k=>{
    const offset=local.locked?.includes(k)?0:Math.min(15,Math.max(-15,offsets[k]??0))
    return [k,Math.min(100,Math.max(0,(local.traits?.[k]??module.traits?.[k]??50)+offset))]
  })) as Traits
  const defaults=derived(traits)
  const settings=Object.fromEntries((Object.keys(limits) as Setting[]).map(k=>
    [k,resolveSetting(k,defaults[k],module.behavior?.[k],local.overrides?.[k])])) as Record<Setting,ReturnType<typeof resolveSetting>>
  const behavior=Object.fromEntries(Object.entries(settings).map(([k,v])=>[k,v.value])) as Required<Behavior>
  return {module:{...module,traits,behavior},settings}
}
