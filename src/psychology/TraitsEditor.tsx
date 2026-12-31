import { IdlePolicyEditor } from './IdlePolicyEditor'
import { ProgramEditor } from './social/ProgramEditor'
import { useState } from 'react'
import { traitKeys, limits, type Local, type Trait, type Setting, type Override } from './config'
import { builtinPresets, applyTemplate, asPreset, editableTraits, traitNames } from './presets'
import { previewDraft, usePreview } from './preview'
import { isTauri } from '@tauri-apps/api/core'
import { saveShelf, type Preset, type Shelf, type Snapshot } from './repository'
import './editor.css'

const labels:Record<Setting,string>={
  idleRate:'空闲频率倍率',chance:'行动概率',temperature:'效用温度',patience:'耐心次数',anger:'生气概率',
  cling:'未生气时撒娇概率',calmMs:'平复毫秒',comfort:'安抚次数',flee:'躲开概率',escape:'挣脱概率',invite:'主动邀约倍率',
}
const percentages=new Set<Setting>(['chance','anger','cling','flee','escape'])
const display=(n:number,percent=false)=>percent?Number((n*100).toFixed(2))+'%':String(Number(n.toFixed(3)))

export function TraitsEditor({draft,change,shelf,setShelf,report,busy}:{
  draft:Snapshot;change:(next:Snapshot)=>void;shelf:Shelf;setShelf:(next:Shelf)=>void
  report:(message:string)=>void;busy:(value:boolean)=>void
}){
  const [seed,setSeed]=useState(1)
  const [name,setName]=useState('')
  const [pending,choose]=useState<Preset>()
  const [target,select]=useState('')
  const [retain,keep]=useState(true)
  const [history,remember]=useState<Snapshot[]>([])
  const [deleting,remove]=useState(false)
  const effective=usePreview(draft)
  if(!draft.module) return <p>请重新读取或检查性格配方。</p>
  const {local}=draft
  const traits=editableTraits(draft)
  const locks=local.locked??[]
  const selected=shelf.presets.find(p=>p.module.id===target)
  const preview=pending && editableTraits(applyTemplate(draft,pending,retain))
  async function randomize(){
    busy(true)
    try {
      const {rolled}=await previewDraft(draft,seed)
      if(rolled) update({traits:rolled})
    } catch(error){report(String(error))} finally {busy(false)}
  }
  function edit(next:Snapshot) {
    remember(h=>[...h.slice(-15),draft])
    change(next)
    report('')
  }
  const update=(patch:Partial<Local>)=>edit({...draft,local:{...local,...patch}})
  function lock(key:Trait,enabled:boolean){
    update({locked:enabled?[...locks,key]:locks.filter(k=>k!==key)})
  }
  async function store(mode:'new'|'rename'|'delete') {
    busy(true)
    try {
      const presets=mode==='new'?[...shelf.presets,asPreset(draft,name,'user-'+crypto.randomUUID())]:
        mode==='rename'?shelf.presets.map(p=>p===selected?{...p,name:name.trim()}:p):shelf.presets.filter(p=>p!==selected)
      if(presets.some(p=>builtinPresets.some(x=>x.name===p.name))) throw Error('名称与内置性格重复')
      const result=await saveShelf({...shelf,presets})
      setShelf(result)
      select(mode==='new'?result.presets.at(-1)!.module.id:mode==='delete'?'':target)
      remove(false);setName('');choose(undefined)
      report('性格库已单独保存。已应用的副本保持不变。')
    } catch(error){report(String(error))}
    finally {busy(false)}
  }
  function override(key:Setting,value?:Override) {
    const next={...local.overrides}
    if (value) next[key]=value
    else delete next[key]
    update({overrides:next})
  }
  return <div className="mind-editor">
    <div className="mind-row"><strong>模板 · {local.sourceName??draft.module.id}</strong>
      <button type="button" disabled={!history.length} onClick={()=>{
        const prev=history.at(-1)
        if(prev) {change(prev);remember(history.slice(0,-1))}
      }}>撤销调整</button></div>
    <div className="mind-row">{builtinPresets.map(p=><button key={p.module.id} type="button"
      aria-pressed={pending?.module.id===p.module.id} onClick={()=>choose(p)}>{p.name}</button>)}</div>
    <details><summary>我的性格库 · {shelf.presets.length} 项</summary>
      <p>另存公开配方和当前八维数值。权限、锁定、单项策略和经历留在本只。</p>
      {shelf.problem?<p role="alert">{shelf.problem}</p>:<>
        <div className="mind-row">
          <select aria-label="自定义性格" value={target} onChange={e=>{select(e.target.value);remove(false)}}>
            <option value="">选择自定义性格</option>
            {shelf.presets.map(p=><option value={p.module.id} key={p.module.id}>{p.name}</option>)}
          </select>
          <button type="button" disabled={!selected} onClick={()=>choose(selected)}>查看差异</button>
          <button type="button" disabled={!selected} onClick={()=>remove(!deleting)}>删除模板</button>
          {deleting&&<button type="button" onClick={()=>void store('delete')}>确认删除「{selected?.name}」</button>}
        </div>
        <div className="mind-row"><input placeholder="新名称" aria-label="性格名称" maxLength={48} value={name} onChange={e=>setName(e.target.value)}/>
          <button type="button" disabled={!name.trim()} onClick={()=>void store('new')}>另存为性格</button>
          <button type="button" disabled={!selected||!name.trim()} onClick={()=>void store('rename')}>重命名</button>
        </div>
      </>}
    </details>
    {pending&&<div className="mind-difference">
      <strong>套用「{pending.name}」将替换模板规则</strong>
      <p>{traitKeys.map(k=>traitNames[k]+' '+traits[k]+' → '+(preview?.[k] ?? 50)).join('　')}</p>
      <label><input type="checkbox" checked={retain} onChange={e=>keep(e.target.checked)}/>保留本只微调</label>
      <p>保留锁定维度、单项策略与成长偏移。如需重置，展开下方「习惯与性格成长」。</p>
      <div className="mind-row"><button type="button" onClick={()=>{edit(applyTemplate(draft,pending,retain));choose(undefined)}}>应用到草稿</button>
      <button type="button" onClick={()=>choose(undefined)}>取消替换</button></div>
    </div>}
    <div className="mind-traits">{traitKeys.map(k=><div key={k}>
      <label>{traitNames[k]} <b>{traits[k]}</b><input type="range" min={0} max={100} step={1} value={local.traits?.[k] ?? draft.module!.traits?.[k] ?? 50}
        aria-label={traitNames[k]} disabled={locks.includes(k)} onChange={e=>update({traits:{...local.traits,[k]:Number(e.target.value)}})}/></label>
      <label><input type="checkbox" aria-label={'锁定'+traitNames[k]} checked={locks.includes(k)}
        onChange={e=>lock(k,e.target.checked)}/>锁定</label>
      <button type="button" disabled={locks.includes(k)||local.traits?.[k]===undefined} aria-label={'恢复'+traitNames[k]}
        onClick={()=>{const next={...local.traits};delete next[k];update({traits:next})}}>恢复 {draft.module!.traits?.[k]??50}</button>
    </div>)}</div>
    <div className="mind-row">
      <label>随机种子 <input type="number" value={seed} onChange={e=>setSeed(Number(e.target.value)>>>0)}/></label>
      <button type="button" disabled={!isTauri()} onClick={()=>void randomize()}>随机未锁定维度</button>
    </div>
    <IdlePolicyEditor value={local.idlePolicy} change={idlePolicy=>{
      const next={...local}
      if(idlePolicy) next.idlePolicy=idlePolicy
      else delete next.idlePolicy
      edit({...draft,local:next})
    }}/>
    <ProgramEditor value={local.programs} change={programs=>update({programs})}/>
    <details><summary>高级响应参数 · {Object.keys(local.overrides??{}).length} 项单独调整</summary>
      <p>跟随性格会按八维特征重算。相对值乘一次，固定值直接生效，关闭保留原有手动操作。</p>
      {(Object.keys(limits) as Setting[]).map(k=>{
        const ov=local.overrides?.[k],mode=ov?.mode??'inherit',result=effective?.settings[k]
        const percent=percentages.has(k)&&mode!=='relative', scale=percent?100:1
        const [lo,hi]=mode==='relative'?[0,4]:limits[k]
        return <div className="mind-response" key={k}>
          <div className="mind-row"><strong>{labels[k]}</strong>
            <select aria-label={labels[k]+'模式'} value={mode} onChange={e=>{
              const m=e.target.value as 'inherit' | Override['mode']
              override(k,m==='inherit'?undefined:m==='off'?{mode:m}:{mode:m,value:m==='relative'?1:Math.max(lo,result?.value??lo)})
            }}>{[['inherit','跟随'],['relative','相对'],['fixed','固定'],['off','关闭']].map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>
            {ov&&mode!=='off'&&<label><input aria-label={labels[k]+'数值'} type="number" min={lo*scale} max={hi*scale}
              value={Number(((ov.value??0)*scale).toFixed(4))} step={mode==='fixed'&&['patience','calmMs','comfort'].includes(k)?1:'any'}
              onChange={e=>override(k,{...ov,value:Number(e.target.value)/scale})}/>{percent?'%':mode==='relative'?' 倍':''}</label>}
          </div>
          <small>{result?.steps.map(s=>s.source+' '+display(s.value,percentages.has(k))).join(' → ') ?? (isTauri()?'等待原生校验':'浏览器仅编辑草稿，随机与有效值需桌面版')}</small>
        </div>
      })}
    </details>
  </div>
}
