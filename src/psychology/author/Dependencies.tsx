import {useEffect, useState} from 'react'
import {readLibrary, type CatalogSnapshot} from '../../appearance/catalog'
import type {PsychologyModule} from '../config'

export function rebind(recipe:PsychologyModule,from:string,to:string,major:number){
  const next=structuredClone(recipe)
  const dependency=next.dependencies?.find(d=>d.sourceId===from)
  if(!dependency||dependency.major!==major)throw Error('依赖主版本不符')
  if(next.dependencies?.some(d=>d.sourceId===to&&d!==dependency))throw Error('目标来源已有依赖，请先合并动作清单')
  dependency.sourceId=to
  for(const expression of next.expressions??[])for(const variant of expression.variants){
    if(variant.sourceId===from)variant.sourceId=to
  }
  return next
}

export function Dependencies({recipe,catalog,change}:{recipe:PsychologyModule;catalog:CatalogSnapshot;change:(m:PsychologyModule)=>void}){
  const [libraries,show]=useState<Record<string,number>>({})
  const [error,report]=useState('')
  const sources=[...new Set(catalog.items.map(row=>row.sourceId))]
  const requested=recipe.dependencies??[]
  // Only query listed, installed sources. A string supplied in a file never
  // becomes a path or remote endpoint.
  useEffect(()=>{
    let active=true
    show({});report('')
    if(!requested.length)return
    const matches=sources.filter(source=>requested.some(d=>d.actions.some(id=>catalog.items.some(row=>
      row.sourceId===source&&row.actionId===id&&!row.reason))))
    void Promise.all(matches.map(async id=>{
      try{return [id,(await readLibrary(id)).major??1] as const}
      catch{return [id,0] as const}
    })).then(values=>{if(active)show(Object.fromEntries(values))})
    return ()=>{active=false}
  },[catalog,recipe.dependencies])
  return <>{requested.map((d,i)=>{
    const matching=sources.filter(s=>libraries[s]===d.major&&d.actions.every(id=>catalog.items.some(a=>
      a.sourceId===s&&a.actionId===id&&!a.reason&&a.kind!=='rule')))
    return <div className="psy-panel" key={i}>
      <p>{d.sourceId} v{d.major} · {d.actions.join('、')}</p>
      <p>{matching.includes(d.sourceId)?'目录和主版本匹配':'来源缺失、不可用或版本不符，保留禁用引用'}</p>
      <label>重绑此来源<select value="" onChange={e=>{
        try{change(rebind(recipe,d.sourceId,e.target.value,d.major));report('')}
        catch(e){report(String(e))}
      }}>
        <option value="" disabled>选择包含全部动作的同主版本来源</option>
        {matching.filter(s=>s!==d.sourceId).map(s=><option key={s} value={s}>{s} · v{libraries[s]}</option>)}
      </select></label>
    </div>
  })}
    {error&&<p role="alert">{error}</p>}
  </>
}
