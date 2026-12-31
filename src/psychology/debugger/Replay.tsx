import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { PsychologyModule } from '../config'
import { isTauri } from '@tauri-apps/api/core'
import { simulationSettings, unavailable, useSimulation, type Simulation, type Numeric, type SimulationResult } from './runTrial'
import type { Snapshot } from '../repository'
import { moods, type Mood } from '../../appearance/touchLabels'
import { simulationEvents as names, number, percent, reason, traits } from './labels'
import { Readings, Result } from './Results'
import { NumberField } from './Trial'
import {
  actors, examples, simulatedActions, exportScenario, feedbackRecipe, outcomes, parseScenario, sampleRecipe,
  scenario, simulationKinds, step, type Actor, type ActorInput, type Contrast, type Scenario, type Step, type ReplayView, type Statistics,
} from './timeline'

const Stage=lazy(()=>import('../../panels/RehearsalStage'))
const results = {complete:'成功',missing:'缺少素材',busy:'忙碌',refuse:'拒绝',interrupt:'中断','work-takeover':'工作抢占'}
const params = {courage:'勇敢',trust:'信任对方',halfLifeMs:'恐惧半衰期（毫秒）',growth:'模拟成长（0 关，1 开）'}
const inputs = {courage:'勇敢',sensitivity:'敏感',friendliness:'友善',fear:'恐惧',arousal:'唤醒度',rest:'休息缺口'}
const fields = Object.keys(inputs) as (keyof typeof inputs)[]

export function Replay({config, snapshot, copy}:{config?:PsychologyModule; snapshot?:Snapshot; copy?:Numeric}) {
  const [source,pick]=useState<'example'|'current'|'copy'>(copy?'copy':'example')
  const sample=useMemo(sampleRecipe,[])
  return <section aria-label="多角色回放">
    <p>虚拟角色和回执只在本页有效。单宠仅模拟内置身体动作，可按角色选择可用项。自制资源和设备能力不在试算范围内，不发通知或更改桌面。模拟信任和近期经历从合成初值开始。</p>
    <label>起点<select value={source} onChange={e=>pick(e.target.value as typeof source)}>
      <option value="example">合成示例 · 可导出</option>
      {config && <option value="current">{snapshot?'本只设置':'当前配方'} · 仅本页</option>}
      {config && copy && <option value="copy">脱敏现场数值 · 仅本页</option>}
    </select></label>
    <Lab key={source} recipe={source==='example'?sample:config!} portable={source==='example'} copy={source==='copy'?copy:undefined}
      snapshot={source==='example'?undefined:snapshot}/>
  </section>
}

function Lab({recipe:base,copy,snapshot,portable}:{recipe:PsychologyModule; copy?:Numeric; snapshot?:Snapshot; portable:boolean}) {
  const [script,set]=useState<Scenario>(()=>({...scenario('ball'),revision:base.revision}))
  const recipe=script.fixture ? feedbackRecipe : base
  const [cursor,seek]=useState(0)
  const [running,run]=useState(false)
  const [actor,choose]=useState<Actor>('A')
  const [compare,toggle]=useState(false)
  const [contrast,change]=useState<Contrast>({field:'courage',value:90})
  const [raw,edit]=useState('')
  const [notice,tell]=useState('')
  const [stats,sample]=useState<Statistics>()
  const {steps,size,initial,seed}=script
  const cast=actors.slice(0,size)
  const actionIds=initial[actor]?.actions ?? simulatedActions.map(a=>a.id)
  const {simulate,cancel,pending,error}=useSimulation()
  const available=isTauri()
  const [refresh,retry]=useState(0)
  const request=useMemo<Simulation>(()=>({config:recipe,script,copy,...simulationSettings(snapshot),
    until:steps.length,contrast:compare?contrast:undefined}),[recipe,script,copy,snapshot,steps.length,compare,contrast])
  const [loaded,store]=useState<{request:Simulation; result:SimulationResult}>()
  const result=loaded?.request===request ? loaded.result : undefined
  const left=result?.pages[cursor]?.left
  const right=result?.pages[cursor]?.right
  const diff=result?.difference
  const state=result?.base[actor]
  const values={...state?.traits,fear:state?.emotion?.fear,rest:state?.needs?.rest,arousal:state?.mood?.arousal,...initial[actor]}
  useEffect(()=>{
    if(!available) return
    run(false)
    sample(undefined)
    const timer=window.setTimeout(()=>simulate(request,result=>store({request,result})),120)
    return ()=>{window.clearTimeout(timer);cancel()}
  },[request,available,simulate,cancel,refresh])
  function batch(total:1|100,continuous:boolean) {
    run(false)
    sample(undefined)
    simulate({...request,until:cursor,contrast:undefined,batch:{actor,total,continuous}}, reply=>sample(reply.stats))
  }
  useEffect(()=>{
    if(!running) return
    if(cursor>=steps.length){run(false);return}
    const timer=window.setTimeout(()=>seek(cursor+1),700)
    return ()=>window.clearTimeout(timer)
  },[running,cursor,steps])
  function move(n:number){run(false);seek(n);sample(undefined);if(result && pending)cancel()}
  function update(next:Scenario,position=0){
    move(position)
    set(next)
    if(actors.indexOf(actor)>=next.size) choose('A')
    tell('')
  }
  function patch(values:ActorInput){update({...script,initial:{...initial,[actor]:{...initial[actor],...values}}})}
  function modify(index:number,drop:number,...items:Step[]){
    const next=steps.slice()
    next.splice(index,drop,...items)
    update({...script,steps:next},Math.min(cursor,index))
  }
  function load(){
    try{
      const next=parseScenario(raw)
      if(next.revision!==(next.fixture ? feedbackRecipe : base).revision) throw Error()
      update(next)
      tell('已读取合成时间轴。')
    } catch {tell('无法载入。请检查版本、角色、数值和事件。')}
  }
  return <>
    {snapshot?.local.idlePolicy && <p>本只空闲限制按虚拟时间试算，从 00:00 开始。各角色的计数从零起算，不读取桌面的次数。</p>}
    {!available && <p role="status">{unavailable} 仍可编辑和导出合成时间轴。</p>}
    {error && <p role="alert">{error}</p>}
    {available && (pending ? <button type="button" onClick={cancel}>取消试算</button>
      : !result && <button type="button" onClick={()=>retry(n=>n+1)}>重新试算</button>)}
    <div className="mind-row">
      {(Object.keys(examples) as (keyof typeof examples)[]).map(key=>
        (key!=='handoff'||portable) && <button key={key} type="button" onClick={()=>update(key==='handoff'?scenario(key):{...scenario(key),revision:base.revision})}>{examples[key]}</button>)}
    </div>
    <div className="mind-controls">
      <label>角色数<select value={size} onChange={e=>{
        const n=+e.target.value
        update({...script,size:n,steps:steps.map(row=>({...row,who:actors.indexOf(row.who)<n?row.who:'A',targeted:false}))})
      }}>{[1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
      {script.draw!==undefined && <span>时间轴使用固定分位 {script.draw}
        <button type="button" onClick={()=>update({...script,draw:undefined})}>改用种子</button></span>}
      <NumberField label="随机种子" value={seed} max={2147483647} set={seed=>update({...script,seed})}/>
    </div>
    <details>
      <summary>角色初值和双向信任</summary>
      <div className="mind-controls">
        <label>编辑角色<select value={actor} onChange={e=>{move(cursor);choose(e.target.value as Actor)}}>{cast.map(id=><option key={id}>{id}</option>)}</select></label>
        <label>原地安慰（仅试算）
          <select value={String(initial[actor]?.comfort??'unbound')} onChange={e=>{
            const value=e.target.value
            patch({comfort:value==='unbound'?undefined:value==='true'})
          }}>
            <option value="unbound">未绑定</option>
            <option value="false">已停用</option>
            <option value="true">已启用</option>
          </select>
        </label>
        {fields.map(key=>(key!=='rest'||recipe.needs?.rest) && <NumberField label={inputs[key]} key={key} value={values[key]??0}
          set={n=>patch({[key]:n})}/>)}
        {cast.filter(k=>k!==actor).map(key=><NumberField label={actor+' → '+key+' 信任（-1 未知）'} key={key}
          min={-1} value={initial[actor]?.trust?.[key]??-1}
          set={n=>patch({trust:{...initial[actor]?.trust,[key]:n<0?undefined:n}})}/>)}
      </div>
      <fieldset>
        <legend>{actor} 可用的内置单宠动作</legend>
        <div className="mind-controls">
          {simulatedActions.map(({id,name})=><label key={id}><input type="checkbox"
            checked={actionIds.includes(id)} onChange={e=>patch({actions:e.target.checked?
              [...actionIds,id]:actionIds.filter(item=>item!==id)})}/>{name}</label>)}
        </div>
        <button type="button" onClick={()=>patch({actions:undefined})}>恢复全部动作</button>
        <button type="button" onClick={()=>patch({actions:[]})}>模拟全部缺失</button>
      </fieldset>
    </details>
    <details>
      <summary>编辑时间轴 · {steps.length}/64</summary>
      {steps.map((item,i)=>{
        const replace=(patch:Partial<Step>)=>modify(i,1,{...item,...patch})
        return <fieldset className="mind-option" key={i}>
          <legend>第 {i+1} 步</legend>
          <div className="mind-controls">
            <NumberField label="等待毫秒" value={item.waitMs} max={86400000} set={waitMs=>replace({waitMs})}/>
            <label>事件<select value={item.kind} onChange={e=>replace({kind:e.target.value as Step['kind'],targeted:false})}>
              {simulationKinds.map(k=><option value={k} key={k}>{names[k]}</option>)}
            </select></label>
            <label>角色<select value={item.who} onChange={e=>replace({who:e.target.value as Actor,targeted:false})}>
              {cast.map(k=><option key={k}>{k}</option>)}
            </select></label>
            {item.kind==='touch.soothe.confirmed' && size>1 && <label>
              <input type="checkbox" checked={!!item.targeted} onChange={e=>replace({targeted:e.target.checked,peer:cast.find(id=>item.who!==id)!})}/>指定合成来源
            </label>}
            {(item.kind.startsWith('social.')||item.targeted) && <label>对象<select value={item.peer} onChange={e=>replace({peer:e.target.value as Actor})}>
              {actors.map(k=><option key={k} disabled={!cast.includes(k)||k===item.who}>{k}</option>)}
            </select></label>}
            <label>执行条件<select value={item.outcome} onChange={e=>replace({outcome:e.target.value as Step['outcome']})}>
              {outcomes.map(k=><option value={k} key={k}>{results[k]}</option>)}
            </select></label>
          </div>
          <div className="mind-row">
            <button type="button" onClick={()=>move(i+1)}>跳到本步</button>
            <button type="button" disabled={!i} onClick={()=>modify(i-1,2,item,steps[i-1]!)}>上移</button>
            <button type="button" disabled={i===steps.length-1} onClick={()=>modify(i,2,steps[i+1]!,item)}>下移</button>
            <button type="button" disabled={steps.length>=64} onClick={()=>modify(i,0,step('sim.wait',1000,actor))}>前插一步</button>
            <button type="button" onClick={()=>modify(i,1)}>删除</button>
          </div>
        </fieldset>
      })}
      <div className="mind-row">
        <button type="button" disabled={steps.length>=64} onClick={()=>modify(steps.length,0,step('pet.idle',1000,actor))}>新增事件</button>
        <button type="button" disabled={!recipe.behavior?.patience||steps.length+(recipe.behavior?.patience??0)>64}
          onClick={()=>modify(steps.length,0,...Array.from({length:recipe.behavior!.patience!},()=>step('touch.poke.confirmed',500,actor)))}>
          追加连戳至设定门槛
        </button>
      </div>
    </details>
    <label><input type="checkbox" checked={compare} onChange={e=>toggle(e.target.checked)}/>固定种子，对照一项参数</label>
    {compare && <div className="mind-controls">
      <label>对照项<select value={contrast.field} onChange={e=>change({field:e.target.value as Contrast['field'],value:e.target.value==='halfLifeMs'?5000:e.target.value==='growth'?0:90})}>
        {Object.entries(params).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
      <NumberField label="对照值" value={contrast.value} min={contrast.field==='halfLifeMs'?100:0}
        max={contrast.field==='halfLifeMs'?3600000:contrast.field==='growth'?1:100} set={value=>change({...contrast,value})}/>
    </div>}
    <p>回放版本 {script.version} · 配方 {recipe.id} v{script.revision} · 内置目录 {script.catalogRevision} · 第 {cursor}/{steps.length} 步 · 虚拟时间 {left?.at??'—'} ms</p>
    <input type="range" aria-label="定位步骤" min={0} max={steps.length} value={cursor} onChange={e=>move(+e.target.value)}/>
    <div className="mind-row">
      <button type="button" disabled={!steps.length||!result||pending} onClick={()=>{if(cursor===steps.length) move(0);run(!running)}}>{running?'暂停':'播放'}</button>
      <button type="button" onClick={()=>move(0)}>回到初值</button>
      <button type="button" disabled={cursor>=steps.length} onClick={()=>move(cursor+1)}>单步</button>
      <button type="button" disabled={cursor>=steps.length} onClick={()=>move(steps.length)}>快进至结尾</button>
      {right && (diff==null?<span>暂无分歧</span>:<button type="button" onClick={()=>move(diff+1)}>首次分歧 · 第 {diff+1} 步</button>)}
    </div>
    {!running && left?.frame && <Suspense fallback={<small>读取片段…</small>}><Stage key={cursor} frame={left.frame}/></Suspense>}
    <div className="mind-comparison">
      {left && <View recipe={recipe} title="基准" data={left}/>}
      {right && <View recipe={contrast.field==='halfLifeMs'?{...recipe,response:{...recipe.response,fear:{halfLifeMs:contrast.value}}}:recipe} title={'对照 · '+params[contrast.field]+' '+contrast.value} data={right}/>}
    </div>
    <details>
      <summary>角色 {actor} 的空闲机会 · 从当前步批量试算</summary>
      <div className="mind-row">
        <button type="button" disabled={!left||pending} onClick={()=>batch(1,false)}>试算一次</button>
        <button type="button" disabled={!left||pending} onClick={()=>batch(100,false)}>每次重置 100 次</button>
        <button type="button" disabled={!left||pending} onClick={()=>batch(100,true)}>连续生活 100 分钟</button>
      </div>
      {stats && <>
        <p>总计 {stats.counts.total} · 合格 {stats.counts.eligible} · 安静 {stats.counts.quiet} · 选中 {stats.counts.selected}
          {' · '}起播 {stats.counts.started} · 完成 {stats.counts.completed} · 中断 {stats.counts.interrupted}</p>
        {stats.rows.map(([key,row])=><p key={key}>{key} · 平均理论概率 {percent(row.expected)} · 实际 {row.actual}/{stats.counts.total}</p>)}
      </>}
    </details>
    {portable && <details>
      <summary>合成时间轴 JSON</summary>
      <textarea aria-label="合成时间轴" rows={5} value={raw} maxLength={32768} onChange={e=>edit(e.target.value)}/>
      <div className="mind-row">
        <button type="button" onClick={()=>{edit(exportScenario(script));tell('可复制上方内容。仅包含合成初值、种子、版本和事件。')}}>导出合成场景</button>
        <button type="button" onClick={load}>载入合成场景</button>
      </div>
      <p role="status">{notice}</p>
    </details>}
  </>
}

function View({recipe,title,data}:{recipe:PsychologyModule;title:string;data:ReplayView}) {
  const frame=data.frame
  return <section aria-label={title}>
    <b>{title}</b>
    {Object.entries(data.cast).map(([key,guest])=><details key={key}>
      <summary>{key} · 恐惧 {number(guest.state.emotion.fear)} · 生气 {number(guest.state.emotion.anger)}</summary>
      <Readings state={guest.state} config={recipe}/>
      {!!guest.development.habitCount && <p>模拟第 {guest.development.day} 日 · 习惯 {guest.development.habitCount} 项
        {' · '}有效合作 {guest.development.sessions} 场</p>}
      {Object.entries(guest.development.offsets).map(([field,value])=><p key={field}>
        {traits[field as keyof typeof traits]} · 偏移 {value} → {guest.state.traits[field as keyof typeof traits]}</p>)}
      {Object.entries(guest.trust).map(([peer,v])=>v!==undefined&&<p key={peer}>{key} → {peer} 信任 {number(v)}</p>)}
    </details>)}
    {frame && <>
      <p>{frame.item.who} · {names[frame.item.kind]} · {reason(frame.status)}</p>
      {frame.touch && <p>次数 {frame.touch.count} · 生气率 {percent(frame.touch.anger)}{frame.touch.locked && ' · 已锁定'}
        {' '}{frame.touch.mood && moods[frame.touch.mood as Mood]}</p>}
      {frame.afterTrust!==undefined && <p>信任 {frame.beforeTrust??'未知'} → {frame.afterTrust}</p>}
      {Object.entries(frame.growth??{}).map(([key,value])=><p key={key}>{traits[key as keyof typeof traits]}成长偏移 {value}</p>)}
      {frame.observation && <p>旁观 · {reason(frame.observation.reason)} {frame.observation.program}</p>}
      {Object.entries(frame.experience??{}).map(([key,n])=>n!=null&&<p key={key}>近期经历 · {key} · 修正 {number(n)}</p>)}
      {frame.detail && <Result value={frame.detail}/>}
    </>}
  </section>
}
