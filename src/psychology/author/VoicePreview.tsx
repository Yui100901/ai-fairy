import { useState, useEffect } from 'react'
import type { Profile } from '../../profiles/model'
import { adaptVoice, type FrozenVoice, voiceRange } from '../../voice/expression'
import { defaultTts, previewBody, resolveSpeech, type Kind, type Service, type TtsConfig } from '../../voice/tts'
import { voiceStyles, type PsychologyModule } from '../config'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { traitNames as traits, emotionNames as emotions } from '../presets'

const number = (n:number)=>Number(n.toFixed(3))

const names = {follow:'跟随原件', fixed:'固定', relative:'调整', off:'关闭声音'}
const parameters: Record<string,string> = {speed:'语速',pitch:'音高',emotion:'情感',instructions:'指令',style:'风格'}
const list = (keys:string[]) => keys.map(k => parameters[k]).join('、') || '无'
const sample = '今天真开心。'
function fixture(kind: Kind): Service {
  return {
    kind, name:'本地替身', serviceId:kind, revision:1, enabled:true, defaults:{voice:'sample'},
    ...(kind === 'openai' && {model:'demo',instructions:true,speed:true,format:'wav'}),
    ...(kind === 'http' && {template:'{"say":"{{text}}","rate":"{{speed}}","tone":"{{pitch}}","style":"{{emotion}}"}'}),
  }
}
interface Props {recipe:PsychologyModule;pet?:Profile;tts?:TtsConfig}
export function VoicePreview({recipe,pet,tts}:Props) {
  const [index,select] = useState(0)
  const [open,expand] = useState(false)
  const [failed,fail] = useState(false)
  const [kind,choose] = useState<Kind|'saved'>('saved')
  const [values,adjust] = useState<Record<string,number>>({})
  const variants = (recipe.expressions ?? []).flatMap(e => e.variants.map((variant,i) => ({
    variant, label:(recipe.intents?.filter(row=>row.expression===e.id).map(row=>row.id).join('、') || e.id) +
      ' · ' + (i+1) + ' · ' + variant.actionId,
  })))
  const selected = variants[index] ?? variants[0]
  const position = selected ? variants.indexOf(selected) : -1
  const [resolved,show]=useState<{recipe:PsychologyModule;index:number;values:Record<string,number>;frozen:FrozenVoice;intensity:number}>()
  useEffect(()=>{
    if(!isTauri()||!open||position<0)return
    fail(false)
    let current=true
    const timer=setTimeout(()=>{
      void invoke<{frozen:FrozenVoice;intensity:number}>('preview_voice_expression',{module:recipe,index:position,fields:values})
        .then(result=>{if(current)show({recipe,index:position,values,...result})},()=>{if(current){show(undefined);fail(true)}})
    },120)
    return ()=>{current=false;clearTimeout(timer)}
  },[recipe,position,values,open])
  if (!selected) return <p>添加动作变体后可预览语气。</p>
  if(!isTauri())return <p>浏览器可编辑语气，规则试算需桌面版。</p>
  const controls = (['traits','emotion'] as const).flatMap(domain =>
    Object.entries(domain === 'traits' ? traits : emotions).map(([key,label]) => {
      const field = domain+'.'+key
      const value = values[field] ?? (domain==='traits'?recipe.traits?.[key as keyof typeof traits]??50:
        recipe.response?.[key as keyof typeof emotions]?.baseline??0)
      return {field,label,value}
    }))
  const live=resolved?.recipe===recipe && resolved.index===position && resolved.values===values?resolved:undefined
  const frozen=live?.frozen??{mode:'follow'} as FrozenVoice
  const intensity=live?.intensity??0
  const result = kind === 'saved' ? resolveSpeech(tts ?? defaultTts(),pet) :
    resolveSpeech({revision:1,services:[fixture(kind)],global:{serviceId:kind}})
  const {params,changed,inRange,unsupported,fixed} = adaptVoice(result,frozen)
  const {service,capabilities,error} = result
  const quiet = frozen.mode === 'off' || params.volume === 0 || !!error || (kind==='saved' && pet?.dialogue?.voice==='silent')
  return <details className="psy-panel" onToggle={e=>expand(e.currentTarget.open)}><summary>语气预览 · 本地模拟</summary>
    <p>只计算所选表现的参数。替身使用虚构音色和示例句，不联网、不播放，也不会写回精灵。</p>
    <div className="mind-row">
      <label>意图与变体<select value={position} onChange={e=>select(Number(e.target.value))}>
        {variants.map((x,i)=><option key={i} value={i}>{x.label}</option>)}
      </select></label>
      <label>模拟服务<select value={kind} onChange={e=>choose(e.target.value as Kind|'saved')}>
        <option value="saved">原件已保存的服务</option><option value="system">系统替身</option>
        <option value="openai">OpenAI 兼容替身</option><option value="http">HTTP 模板替身</option>
      </select></label>
    </div>
    <details><summary>调整性格与感受 · 当前最高强度 {live ? number(intensity) : '—'}</summary>
      <div className="mind-row">{controls.map(({field,label,value})=>
        <label key={field}>{field.startsWith('traits')?'性格':'感受'} · {label}
          <input type="range" min="0" max="100" value={value}
            onChange={e=>adjust({...values,[field]:Number(e.target.value)})}/>{number(value)}</label>)}
        <button type="button" onClick={()=>adjust({})}>恢复配方值</button></div>
    </details>
    {failed?<p role="alert">语气试算失败，请检查配方。</p>:!live?<p>等待原生试算。</p>:<>
    <p>{names[frozen.mode]} · 台词标签 {frozen.lineTag || '按场景'} · {service?.kind} v{service?.revision}</p>
    {quiet ? <p>{error || '无声展示'}</p> : <>
      <p>语速 {capabilities.speed ? number(params.speed) : '—'} · 音高 {capabilities.pitch ? number(params.pitch) : '—'}
        {' · '}音量 {number(params.volume)} · 保留固定项 {list(fixed)} · 已略过 {list(unsupported)}</p>
      {frozen.style && frozen.mode !== 'follow' && !unsupported.includes('emotion') && !unsupported.includes('instructions') &&
        !fixed.includes('style') && <p>映射风格 · {voiceStyles[frozen.style] || '中性'}</p>}
      {kind !== 'saved' && service &&
        <code>{JSON.stringify(previewBody(service,params,sample))}</code>}
      {kind === 'saved' && changed && service?.kind !== 'system' &&
        <p>{inRange ? '联网前需在应用台词时单独确认参数范围' : '超出范围，自动联网将跳过'} · {voiceRange}</p>}
    </>}
    </>}
  </details>
}
