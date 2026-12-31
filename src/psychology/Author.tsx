import { useEffect, useState } from 'react'
import { PsychologyDebugger } from './Debugger'
import { VoicePreview } from './author/VoicePreview'
import { Trial } from './debugger/Trial'
import { Replay } from './debugger/Replay'
import type { Confirm } from '../studio/LibraryEditor'
import type { Profile } from '../profiles/model'
import { queryCatalog, type CatalogSnapshot } from '../appearance/catalog'
import type { PsychologyModule } from './config'
import { readPsychology, savePsychology, readShelf, saveShelf, type Shelf, type Snapshot } from './repository'
import { applyTemplate, builtinPresets } from './presets'
import { parseRecipe } from './validation'
import { BatchApply } from './author/BatchApply'
import { Dependencies } from './author/Dependencies'
import { RecipeSteps } from './author/RecipeSteps'
import { Fields } from './author/Fields'
import { blank, changed, exportRecipe, fromFile, inspect, json, samples } from './author/recipes'
import './debugger/debugger.css'
import './author/author.css'

interface Props {
  tts?:import('../voice/tts').TtsConfig
  packs?:import('../wardrobe/Preview').Pack[]
  pets:Profile[]; visible:boolean; confirm:Confirm
  onBusy:(value:boolean)=>void; onDirty:(value:boolean)=>void
}
const init=samples[0]!
const sections=['表单','JSON','隔离试算','时间轴与对照','发布与应用','心理状态调试器'] as const
export function Author({visible,pets,packs=[],tts,confirm,onDirty,onBusy}:Props) {
  const [section,show]=useState<typeof sections[number]>('表单')
  const [recipe,set]=useState(init.module)
  const [lastGood,preview]=useState(recipe)
  const [base,baseline]=useState(init)
  const [name,rename]=useState(init.name)
  const [raw,write]=useState<string>()
  const [problem,fail]=useState('')
  const [message,report]=useState('')
  const [filter,search]=useState('')
  const [past,history]=useState<PsychologyModule[]>([])
  const [future,redo]=useState<PsychologyModule[]>([])
  const [catalog,register]=useState<CatalogSnapshot>({revision:0,items:[]})
  const [shelf,sync]=useState<Shelf>({revision:0,presets:[]})
  const [target,select]=useState('')
  const [snapshot,read]=useState<Snapshot>()
  const [refresh,update]=useState(0)
  const [retain,keep]=useState(true)
  const [reading,pending]=useState(false)
  const [source,origin]=useState<string>()
  const pet=pets.find(x=>x.id===target)
  const diff=changed(base.module,recipe)
  const dirty=!!diff.length||name!==base.name||raw!==undefined
  const {warnings,errors}=inspect(recipe,catalog.items)
  const blocked=!!problem||!!errors.length||raw!==undefined
  const available=packs.flatMap(pack=>pack.psychology?[{name:pack.displayName+' · '+pack.packId.slice(-6),module:pack.psychology}]:[])
  const templates=[...samples,...builtinPresets,...available,...shelf.presets]
  const prior=shelf.presets.find(p=>p.module.id===source)
  useEffect(()=>{onDirty(dirty)},[dirty,onDirty])
  useEffect(()=>{
    if(!visible)return
    let live=true
    void Promise.all([queryCatalog(),readShelf()]).then(([catalog,collection])=>{
      if(live){register(catalog);sync(collection)}
    },e=>{if(live)report(String(e))})
    return ()=>{live=false}
  },[visible,refresh])
  useEffect(()=>{
    let live=true
    read(undefined)
    if(visible&&pet)void readPsychology(pet.id).then(x=>{if(live)read(x)},e=>{if(live)report(String(e))})
    return ()=>{live=false}
  },[visible,pet?.id,pet?.revision,refresh])
  function change(next:PsychologyModule,mode:'edit'|'undo'|'redo'='edit') {
    if(mode==='undo'){history(past.slice(0,-1));redo([...future,recipe])}
    else{history([...past.slice(-19),recipe]);redo(mode==='redo'?future.slice(0,-1):[])}
    if(!inspect(next,catalog.items).errors.length)preview(next)
    set(next);write(undefined);fail('');report('')
  }
  function open(module:PsychologyModule,title:string,stored=false,jump?:string) {
    const load=()=>{
      set(module);preview(module);baseline({module,name:title});rename(title);origin(stored?module.id:undefined)
      history([]);redo([]);write(undefined);fail('');report('');search('');show('表单')
      if(jump)focus(jump)
    }
    if(dirty)confirm('替换尚未保存的心理草稿？','替换草稿',load)
    else load()
  }
  function focus(path:string){
    show('表单');search('')
    requestAnimationFrame(()=>{
      const el=document.getElementById(path)
      for(let node=el;node;node=node.parentElement)if(node instanceof HTMLDetailsElement)node.open=true
      el?.scrollIntoView?.({block:'center'})
      ;(el?.matches('input,select')?el:el?.querySelector<HTMLElement>('input,select')??el?.querySelector<HTMLElement>('button'))?.focus()
    })
  }
  async function run(action:()=>Promise<void>){
    pending(true);onBusy(true)
    try{await action()}catch(e){report(String(e))}finally{pending(false);onBusy(false)}
  }
  function store(copy:boolean) {
    void run(async()=>{
      const title=name.trim()
      if(!title||builtinPresets.some(p=>p.name===title))throw Error('请填写独立的配方名称')
      if(!copy&&(!prior||prior.module.revision!==base.module.revision||prior.name!==base.name))
        throw Error('库中版本已变化，可以另存或重新打开')
      const module={...recipe,id:copy?'recipe-'+crypto.randomUUID():source!,revision:copy?1:prior!.module.revision+1}
      const preset={name:title,module,history:copy?[]:[prior!.module,...prior!.history??[]].slice(0,4)}
      const presets=copy?[...shelf.presets,preset]:shelf.presets.map(x=>x===prior?preset:x)
      const result=await saveShelf({...shelf,presets})
      sync(result);baseline(preset);rename(title);set(module);preview(module);origin(module.id)
      history([]);redo([]);report('配方已保存，已应用的精灵不变。')
    })
  }
  const candidate=snapshot&&applyTemplate(snapshot,{module:recipe,name:name.trim()||recipe.id},retain)
  function apply(){
    if(!candidate||!pet||!snapshot)return
    confirm('仅替换 '+pet.name+' · '+pet.id.slice(-6)+' 的模板？保留开关、权限、关系和本地策略。','确认应用',()=>void run(async()=>{
      const fresh=await queryCatalog()
      if(fresh.revision!==catalog.revision) {register(fresh);throw Error('目录已变，请重新检查动作后确认')}
      const result=await savePsychology(pet.id,candidate)
      read(result);report('本只配置已保存 · 版本 '+result.revision+(result.enabled?'':'。请到互动设置中手动启用。'))
    }))
  }
  return <div hidden={!visible} className="fs-body psy-studio">
    <div className="mind-row">
      <strong>心理配方</strong>
      <select aria-label="打开配方" value="" onChange={e=>{
        const i=Number(e.target.value),preset=templates[i]
        if(preset)open(preset.module,preset.name,i>=samples.length+builtinPresets.length+available.length)
      }}>
        <option disabled value="">选择示例或我的配方</option>
        {templates.map((p,i)=><option key={i} value={i}>{p.name} · v{p.module.revision}</option>)}
      </select>
      <button onClick={()=>open(blank(),'新配方')}>新建配方</button>
      <button disabled={!past.length||raw!==undefined} onClick={()=>change(past.at(-1)!,'undo')}>撤销</button>
      <button disabled={!future.length||raw!==undefined} onClick={()=>change(future.at(-1)!,'redo')}>重做</button>
    </div>
    <div className="mind-row">
      {sections.map(s=><button key={s} aria-pressed={s===section} disabled={raw!==undefined&&s!=='JSON'&&s!=='隔离试算'&&s!=='时间轴与对照'}
        onClick={()=>show(s)}>{s}</button>)}
      <small>{dirty?'未保存 · ':''}{diff.length} 项变化 · 动作目录 {catalog.revision}</small>
    </div>
    {message&&<p role="status">{message}</p>}
    {problem&&<p role="alert">{problem}</p>}
    {errors.map((e,i)=><button role="alert" key={i} onClick={()=>focus(e.path)}>{e.ruleId} {e.path} · {e.message}</button>)}
    {warnings.length>0&&<details><summary>检查提示 · {warnings.length}</summary>{warnings.map(w=><p key={w}>{w}</p>)}</details>}
    {section==='表单'&&<div className="psy-panel">
      <label>搜索字段<input aria-label="搜索字段" placeholder="例如 勇敢、halfLifeMs" value={filter} onChange={e=>search(e.target.value)}/></label>
      <p>先编辑事件评价，再让意图引用表现编号。需求采用 0–100 缺口，数值越高越迫切。点击 ↶ 恢复继承。</p>
      <RecipeSteps recipe={recipe} change={change}/>
      <Fields recipe={recipe} items={catalog.items} filter={filter} change={change}/>
    </div>}
    {section==='JSON'&&<div className="psy-panel">
      <textarea aria-label="配方 JSON" spellCheck={false} value={raw??json(recipe)} onChange={e=>write(e.target.value)}/>
      <button onClick={()=>{try{change(parseRecipe(raw??json(recipe)))}catch(e){fail(String(e))}}}>校验并更新表单</button>
      <button onClick={()=>{write(undefined);fail('')}}>放弃文本修改</button>
    </div>}
    {visible&&(section==='隔离试算'||section==='时间轴与对照')&&<div key={json(lastGood)} className="psy-panel mind-debug">
      {blocked&&<p>仍在使用上一个有效配方。</p>}
      <details><summary>最近通过校验的公开配方</summary><pre>{json(lastGood)}</pre></details>
      {section==='隔离试算' ? <>
        <VoicePreview recipe={lastGood} pet={pet} tts={tts}/>
        <Trial config={lastGood}/>
      </> : <Replay config={lastGood}/>}
    </div>}
    {section==='心理状态调试器'&&<div className="psy-panel">
      <select aria-label="调试对象" value={target} onChange={e=>{select(e.target.value);read(undefined)}}>
        <option value="">选择调试原件</option>
        {pets.map(p=><option key={p.id} value={p.id}>{p.name} · {p.id.slice(-6)}</option>)}
      </select>
      <button onClick={()=>update(n=>n+1)}>重新读取配置</button>
      {pet&&snapshot&&<PsychologyDebugger pet={pet} visible={visible} snapshot={snapshot} onEdit={()=>{
        if(!snapshot.module){show('发布与应用');return}
        open(snapshot.module,pet.name+' · 本只配方',false,snapshot.module.traits?'$.traits':'$')
      }}/>}
    </div>}
    {section==='发布与应用'&&<div className="psy-panel">
      <label>配方名称<input value={name} maxLength={48} onChange={e=>rename(e.target.value)}/></label>
      <details><summary>与打开版本比较 · {diff.length} 项</summary>{diff.map((x,i)=><p key={i}>{x}</p>)}</details>
      {shelf.problem&&<p role="alert">{shelf.problem}</p>}
      <div className="mind-row">
        {!!prior?.history?.length&&<select aria-label="历史配方" value="" onChange={e=>{
          const old=prior.history?.[Number(e.target.value)]
          if(old){change(old);report('已载入旧版草稿。更新配方将创建新版本，实例和授权不变。')}
        }}>
          <option disabled value="">回滚到历史草稿</option>
          {prior.history.map((m,i)=><option key={i} value={i}>版本 {m.revision}</option>)}
        </select>}
        <button disabled={blocked||reading||!prior} onClick={()=>store(false)}>更新我的配方</button>
        <button disabled={blocked||reading} onClick={()=>store(true)}>另存一份</button>
        <button onClick={()=>update(n=>n+1)}>刷新目录与目标</button>
      </div>
      <h4>仅应用到所选原件</h4>
      <select aria-label="配方应用对象" value={target} onChange={e=>{select(e.target.value);read(undefined)}}>
        <option value="">请选择精灵</option>
        {pets.map(p=><option value={p.id} key={p.id}>{p.name} · {p.id.slice(-6)}</option>)}
      </select>
      {snapshot&&candidate&&pet&&<>
        <p>{snapshot.problem??('当前版本 '+snapshot.revision+' · '+(snapshot.enabled?'已启用':'未启用，应用后仍关闭'))}</p>
        <label><input type="checkbox" checked={retain} onChange={e=>keep(e.target.checked)}/>保留本只微调、始终保留锁定维度</label>
        <details><summary>查看本只差异</summary>{changed(snapshot,candidate).map((x,i)=><p key={i}>{x}</p>)}</details>
        <button disabled={!snapshot.module} onClick={()=>open(snapshot.module!,snapshot.local.sourceName??snapshot.module!.id)}>读取本只模板</button>
        <button className="psy-save" disabled={blocked||reading||!!snapshot.problem} onClick={apply}>应用到本只</button>
      </>}
      <BatchApply key={JSON.stringify([recipe,name,catalog.revision,pets.map(p=>[p.id,p.revision])])}
        pets={pets} preset={{module:recipe,name:name.trim()||recipe.id}} revision={catalog.revision}
        disabled={blocked||reading} confirm={confirm} run={run} refresh={()=>update(n=>n+1)}/>
      <h4>交换公开配方</h4>
      <p>包含性格基线、事件、曲线、意图、表现和公开引用。不含本只配置、授权、状态或经历。缺少依赖的表现保持禁用。</p>
      <Dependencies recipe={recipe} catalog={catalog} change={change}/>
      <label>导入 JSON<input type="file" accept=".json,application/json" onChange={e=>{
        const file=e.target.files?.[0];e.target.value=''
        if(file)void run(async()=>{const next=await fromFile(file);open(next,next.id)})
      }}/></label>
      <button disabled={blocked} onClick={()=>void run(async()=>{if(await exportRecipe(recipe))report('已请求保存公开配方')})}>导出 psychology.json</button>
    </div>}
  </div>
}
