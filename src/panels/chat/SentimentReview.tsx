import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { ChatTarget } from './api'

interface Preview {
  token:string
  text:string
  revision:number
  version:number
  expiresMs:number
}

const defaults={publicTrait:false,feelings:2,visibleEvent:false,traitFirst:false,neutralIfEmpty:false,maxChars:24}

// The direct binding owns this component. Closing, changing recipients,
// replacing the draft or changing review options retires the old preview.
export function SentimentReview({target,text,serviceRevision,omitMemory,cancel,send}:{
  target:ChatTarget; text:string; serviceRevision:number; omitMemory?:boolean
  cancel:()=>void; send:(token?:string)=>void
}){
  const [options,change]=useState(defaults)
  const [issued,show]=useState<Preview>()
  const [notice,tell]=useState('')
  const [round,refresh]=useState(0)
  const [approved]=useState(()=>new Set<string>())
  useEffect(()=>{
    let active=true
    let timer:number|undefined
    let open:string|undefined
    function discard(token:string){
      if(!approved.has(token)) void invoke('discard_sentiment',{petId:target.petId,token}).catch(()=>{})
    }
    void invoke<Preview>('preview_sentiment',{target,text,serviceRevision,options}).then(result=>{
      if(!active){discard(result.token);return}
      open=result.token
      show(result)
      timer=window.setTimeout(()=>{
        show(undefined)
        tell('预览已过期。请重新读取或跳过。')
        discard(result.token)
        open=undefined
      },result.expiresMs)
    }, error=>{
      if(active) tell(error==='invalid'?'所选字段暂无可发送内容。':'请检查本只心理系统、授权与模型设置。')
    })
    return ()=>{
      active=false
      window.clearTimeout(timer)
      if(open) discard(open)
    }
  },[options,round])
  function reset(next=options){
    show(undefined)
    tell('')
    change(next)
    refresh(n=>n+1)
  }
  return <section className="chat-notice memory-review" aria-label="核对本轮情绪摘要">
    <div>
      <b>仅向当前直连模型提供本轮语气参考</b>
      <p>{notice || (issued ? '将附加「'+issued.text+'」' : '正在本机读取…')}</p>
      {issued && <small>配置 {issued.revision} · 状态 {issued.version} · 发出后无法撤回</small>}
      {omitMemory && <p>本轮已排除事实与最近问答，仍可单独跳过摘要。</p>}
      <details>
        <summary>选择摘要字段</summary>
        <div className="chat-options">
          <label>外显感受<select value={options.feelings} onChange={e=>reset({...options,feelings:+e.target.value})}>
            <option value={2}>最多两项</option><option value={1}>最强一项</option><option value={0}>不附加</option>
          </select></label>
          <label>字数上限<select value={options.maxChars} onChange={e=>reset({...options,maxChars:+e.target.value})}>
            {[8,16,24,40].map(n=><option key={n}>{n}</option>)}
          </select></label>
          <label><input type="checkbox" checked={options.publicTrait} onChange={e=>reset({...options,publicTrait:e.target.checked})}/>公开性格词</label>
          <label><input type="checkbox" disabled={!options.publicTrait} checked={options.traitFirst}
            onChange={e=>reset({...options,traitFirst:e.target.checked})}/>优先性格词</label>
          <label><input type="checkbox" checked={options.visibleEvent} onChange={e=>reset({...options,visibleEvent:e.target.checked})}/>当前可见事件</label>
          <label><input type="checkbox" checked={options.neutralIfEmpty}
            onChange={e=>reset({...options,neutralIfEmpty:e.target.checked})}/>无内容时用「情绪平稳」</label>
        </div>
      </details>
    </div>
    <div className="chat-options">
      <button type="button" onClick={cancel}>取消</button>
      <button type="button" onClick={()=>reset()}>重新读取摘要</button>
      <button type="button" onClick={()=>send()}>跳过摘要并发送</button>
      <button type="button" disabled={!issued} onClick={()=>{
        if(!issued) return
        approved.add(issued.token)
        send(issued.token)
      }}>仅本轮授权并发送</button>
    </div>
  </section>
}
