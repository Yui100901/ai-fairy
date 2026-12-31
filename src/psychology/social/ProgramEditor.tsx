import {useEffect, useState} from 'react'
import {onCatalogChanged, queryCatalog, readLibrary, type CatalogSnapshot} from '../../appearance/catalog'
import type {ActionLibrary} from '../../appearance/actionProtocol'
import type {Local, ProgramBinding, ProgramId} from '../config'
import {checkProgram, programContracts} from './programs'

const names={greet:'打招呼',paper:'传纸团',relay:'三人接力','comfort-in-place':'原地安慰'}
const labels:Record<string,string>={initiator:'发起',responder:'接收',relay:'接力',observer:'旁观'}
const programs=Object.keys(names) as ProgramId[]
export function ProgramEditor({value,change}:{value:Local['programs'];change:(v:Local['programs'])=>void}){
  const [opened,open]=useState(false)
  const [id,choose]=useState<ProgramId>('greet')
  const [catalog,show]=useState<CatalogSnapshot>()
  const [library,load]=useState<ActionLibrary>()
  const [draft,set]=useState<ProgramBinding>()
  const [refresh,reload]=useState(0)
  const [error,report]=useState('')
  const contract=programContracts[id]
  const saved=value?.[id]
  useEffect(()=>{
    if(!opened)return
    let current=true
    show(undefined);report('')
    void queryCatalog().then(c=>{if(current)show(c)},()=>{if(current)report('目录暂不可用')})
    const stop=onCatalogChanged(()=>{if(current)reload(n=>n+1)})
    void stop.catch(()=>{})
    return ()=>{current=false;void stop.then(f=>f()).catch(()=>{})}
  },[opened,refresh])
  useEffect(()=>{
    if(!opened||!draft)return
    let current=true
    load(undefined)
    void readLibrary(draft.sourceId).then(l=>{if(current)load(l)},()=>{if(current)report('来源已不可用，请重新绑定')})
    return ()=>{current=false}
  },[opened,draft?.sourceId,catalog?.revision])
  function reset(next:ProgramId) {
    choose(next);set(value?.[next]);report('')
  }
  const options=catalog?.items.filter(i=>i.kind==='composite'&&i.slots===contract.roles.length&&i.entries.includes('demo')&&!i.reason)??[]
  const action=library?.composites.find(a=>a.id===draft?.actionId)
  const problem=catalog&&draft&&library?checkProgram(id,draft,library,catalog.revision):'请检查来源和目录版本'
  return <details onToggle={e=>{open(e.currentTarget.open);if(e.currentTarget.open)reset(id)}}>
    <summary>伙伴节目适配 · {Object.keys(value??{}).length} 项</summary>
    {opened&&<>
      <p>组合默认仅供试演。单独启用后仍需双方允许，由宿主决定距离、接触、时长和结算。目录变更后请重新选择并检查。</p>
      <div className="mind-row">
        <select aria-label="预约节目" value={id} onChange={e=>reset(e.target.value as ProgramId)}>
          {programs.map(k=><option key={k} value={k}>{names[k]}{value?.[k]?(value[k].enabled?' · 已绑定':' · 已停用'):''}</option>)}
        </select>
        <button type="button" onClick={()=>reload(n=>n+1)}>刷新节目目录</button>
        {saved?.enabled&&<button type="button" onClick={()=>{
          const disabled={...saved,enabled:false}
          change({...value,[id]:disabled})
          set(disabled)
        }}>停用本只绑定</button>}
        {saved&&<button type="button" onClick={()=>{const next={...value};delete next[id];change(next);set(undefined)}}>解除本只绑定</button>}
      </div>
      {id==='comfort-in-place'&&<p>安慰者与接收者须各自绑定并启用。每只只使用自己的角色和台词，任一方解除或停用即不再出演。</p>}
      <p>{contract.roles.length} 个角色 · {contract.segments} 段 · 每段 {contract.durationMs} 毫秒 · 目录 {catalog?.revision??'未读取'}</p>
      <select aria-label="试演组合" value="" onChange={e=>{
        const item=options[Number(e.target.value)]
        if(!catalog||!item)return
        report('')
        set({version:1,enabled:false,sourceId:item.sourceId,actionId:item.actionId,
          catalogRevision:catalog.revision,libraryRevision:item.version,slots:contract.roles.map((_,i)=>i),
          handoffs:Array.from({length:contract.handoffs},()=>''),allowFallback:false})
      }}>
        <option value="" disabled>选择同人数的已发布组合</option>
        {options.map((o,i)=><option key={i} value={i}>{o.name} · {o.sourceId}/{o.actionId}</option>)}
      </select>
      {error&&<p role="alert">{error}</p>}
      {draft&&<>
        <p>{draft.sourceId}/{draft.actionId} · 版本 {draft.libraryRevision}</p>
        <div className="mind-row">{contract.roles.map((role,i)=><label key={role}>{labels[role]??role}
          <select value={draft.slots[i]} onChange={e=>set({...draft,slots:draft.slots.map((s,j)=>j===i?Number(e.target.value):s),enabled:false})}>
            {contract.roles.map((_,j)=><option key={j} value={j}>槽位 {j+1}</option>)}
          </select>
        </label>)}</div>
        {draft.handoffs.map((step,i)=><label key={i}>第 {i+1} 段交接
          <select value={step} onChange={e=>set({...draft,handoffs:draft.handoffs.map((s,j)=>j===i?e.target.value:s),enabled:false})}>
            <option value="">请选择接收方玩耍姿态</option>
            {action?.segments[i]?.steps.filter(s=>s.slot===draft.slots[i+1]&&s.kind==='body'&&s.action==='core:playing'&&s.atMs>0)
              .map(s=><option key={s.id} value={s.id}>{s.id} · {s.atMs} 毫秒</option>)}
          </select>
        </label>)}
        <label><input type="checkbox" checked={draft.allowFallback} onChange={e=>set({...draft,allowFallback:e.target.checked,enabled:false})}/>允许已声明的内置替代</label>
        <label><input type="checkbox" checked={draft.enabled} onChange={e=>set({...draft,enabled:e.target.checked})}/>允许本只在此节目使用该组合</label>
        <p>{problem??'检查通过。互动条件仍以运行时为准。'}</p>
        <button type="button" disabled={!!problem} onClick={()=>change({...value,[id]:draft})}>写入本只草稿</button>
      </>}
    </>}
  </details>
}
