import { lazy, Suspense, useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import type { Profile } from './model'
import type { Preferences } from '../social/model'
import { readPsychology, readShelf, savePsychology, type Snapshot, type Shelf } from '../psychology/repository'
import { applyTemplate, suggest } from '../psychology/presets'
import { GrowthEditor } from '../psychology/GrowthEditor'
import { TraitsEditor } from '../psychology/TraitsEditor'

const Debugger = lazy(async()=>({default:(await import('../psychology/Debugger')).PsychologyDebugger}))
export interface PsychologyPanelProps {
  pet: Profile
  mode: 'traits' | 'debug'
  visible: boolean
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  temperament?: Preferences['temperament']
  onEdit?: () => void
}

export function PsychologyPanel(props:PsychologyPanelProps) {
  if (props.mode === 'debug' && !props.visible) return null
  return <ProfilePanel key={props.mode === 'debug' ? [props.pet.id, props.pet.revision].join('/') : props.pet.id} {...props}/>
}
function ProfilePanel({pet,mode,visible,onDirty,onBusy,temperament,onEdit}:PsychologyPanelProps){
  const [current,setCurrent]=useState<Snapshot>()
  const [draft,edit]=useState<Snapshot>()
  const [shelf,setShelf]=useState<Shelf>({revision:0,presets:[]})
  const [message,report]=useState('')
  const [reload,refresh]=useState(0)
  const [working,setWorking]=useState(false)
  const [key,remount]=useState(0)
  const dirty=!!draft && JSON.stringify(draft)!==JSON.stringify(current)
  function busy(value:boolean){setWorking(value);onBusy(value)}
  useEffect(()=>{onDirty(dirty)},[dirty,onDirty])
  useEffect(()=>{
    if(!visible) return
    let live=true
    void Promise.all([readPsychology(pet.id),mode==='traits'?readShelf():undefined]).then(([snapshot,collection])=>{
      if(!live)return
      if(collection)setShelf(collection)
      const suggested=mode==='debug'||snapshot.module||snapshot.problem?snapshot:applyTemplate(snapshot,suggest(temperament))
      if(dirty && current) {
        if(snapshot.revision!==current.revision) report('本只已在别处更新，草稿仍保留。可放弃草稿并重新读取。')
        return
      }
      setCurrent(suggested);edit(suggested);report(snapshot.problem??'')
      remount(k=>k+1)
    },error=>{if(live)report(String(error))})
    return ()=>{live=false}
  },[pet.id,visible,reload,temperament,mode])
  async function save(){
    if(!draft||working) return
    busy(true)
    try {
      const result=await savePsychology(pet.id,draft)
      setCurrent(result);edit(result);remount(k=>k+1)
      report('已保存本只心理设置 · 版本 '+result.revision)
    } catch(error){report(String(error))}
    finally{busy(false)}
  }
  function discard(){
    edit(undefined);setCurrent(undefined);report('');refresh(n=>n+1)
  }
  if(!current||!draft||current.problem) return <div className="mind-panel">
    <p role="status">{message||'正在读取心理设置…'}</p>
    {!!message&&<button type="button" onClick={discard}>重新读取心理设置</button>}
  </div>
  if(mode==='debug') return <Suspense fallback={<p>正在打开调试器…</p>}>
    <Debugger pet={pet} visible={visible} snapshot={current} onEdit={onEdit}/>
  </Suspense>
  return <fieldset disabled={working} className="mind-panel">
    <div className="mind-row"><strong>{pet.name} · 性格与心理</strong>
      <label><input type="checkbox" checked={draft.enabled} onChange={e=>edit({...draft,enabled:e.target.checked})}/>启用心理系统</label>
    </div>
    {!draft.enabled&&<p>当前沿用原互动性格。可以先调整模板，勾选启用并保存后用于这只精灵。</p>}
    {!isTauri()&&<p>浏览器预览无法读取桌面心理配置，演示更改仅保留在当前页面。</p>}
    {onEdit&&<button type="button" onClick={onEdit}>前往伙伴互动</button>}
    <TraitsEditor key={key} draft={draft} change={edit} shelf={shelf} setShelf={setShelf} report={report} busy={busy}/>
    <GrowthEditor key={'growth-'+key} petId={pet.id} snapshot={draft} change={edit} busy={busy} report={report}
      onReset={development => {
        setCurrent({...current,development});edit({...draft,development});remount(n=>n+1)
      }}/>
    <label><input type="checkbox" checked={!!draft.local.tracking}
      onChange={e=>edit({...draft,local:{...draft.local,tracking:e.target.checked}})}/>记录本次运行的决策明细（最多 100 条）</label>
    {message&&<p role="status">{message}</p>}
    <div className="mind-row mind-save">
      <button type="button" className="mind-primary" disabled={!dirty} onClick={()=>void save()}>保存本只心理设置</button>
      <button type="button" onClick={discard}>{dirty?'放弃草稿并重新读取':'重新读取'}</button>
      <small>{dirty?'有未保存修改':'配置版本 '+current.revision}</small>
    </div>
  </fieldset>
}
