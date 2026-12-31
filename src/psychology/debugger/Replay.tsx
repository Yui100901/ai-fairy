import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { PsychologyModule } from '../config'
import type { MindState } from '../engine'
import type { Snapshot } from '../repository'
import { moods, type Mood } from '../../pet/touchMood'
import { events, number, percent, reason } from './labels'
import { Readings, Result } from './Results'
import { NumberField } from './Trial'
import {
  actors, batch, examples, exportScenario, firstDifference, outcomes, parseScenario, replay, sampleRecipe,
  scenario, simulationKinds, step, type Actor, type ActorInput, type Contrast, type Scenario, type Step,
} from './timeline'

const Stage=lazy(()=>import('./Stage'))
const names = {...events, 'sim.wait':'仅等待', 'sim.costume':'换装', 'sim.reminder':'合成提醒'}
const results = {complete:'成功',missing:'缺少素材',busy:'忙碌',refuse:'拒绝',interrupt:'中断','work-takeover':'工作抢占'}
const params = {courage:'勇敢',trust:'信任对方',halfLifeMs:'恐惧半衰期（毫秒）'}
const inputs = {courage:'勇敢',sensitivity:'敏感',friendliness:'友善',fear:'恐惧',arousal:'唤醒度',rest:'休息缺口'}
const fields = Object.keys(inputs) as (keyof typeof inputs)[]

export function Replay({config, snapshot, copy}:{config?:PsychologyModule; snapshot:Snapshot; copy?:MindState}) {
  const [source,pick]=useState<'example'|'current'|'copy'>(copy?'copy':'example')
  const sample=useMemo(sampleRecipe,[])
  return <section aria-label="多角色回放">
    <p>在本页模拟角色与回执。只读取内置动作目录，外部素材按不可用处理。可单独打开合成舞台，不发通知或更改桌面。</p>
    <label>起点<select value={source} onChange={e=>pick(e.target.value as typeof source)}>
      <option value="example">合成示例 · 可导出</option>
      {config && <option value="current">本只设置 · 仅本页</option>}
      {config && copy && <option value="copy">脱敏现场数值 · 仅本页</option>}
    </select></label>
    <Lab key={source} recipe={source==='example'?sample:config!} copy={source==='copy'?copy:undefined}
      snapshot={source==='example'?undefined:snapshot}/>
  </section>
}

function Lab({recipe,copy,snapshot}:{recipe:PsychologyModule; copy?:MindState; snapshot?:Snapshot}) {
  const [script,set]=useState<Scenario>(()=>({...scenario('ball'),revision:recipe.revision}))
  const [cursor,seek]=useState(0)
  const [running,run]=useState(false)
  const [actor,choose]=useState<Actor>('A')
  const [compare,toggle]=useState(false)
  const [contrast,change]=useState<Contrast>({field:'courage',value:90})
  const [raw,edit]=useState('')
  const [notice,tell]=useState('')
  const [stats,sample]=useState<ReturnType<typeof batch>>()
  const {steps,size,initial,seed}=script
  const cast=actors.slice(0,size)
  const base=replay(recipe,script,{copy,snapshot,until:0})
  const left=replay(recipe,script,{copy,snapshot,until:cursor})
  const right=compare?replay(recipe,script,{copy,snapshot,until:cursor,contrast}):undefined
  const diff=right?firstDifference(left.frames,right.frames):-1
  const state=base.cast[actor]!.state
  const values={...state.traits,fear:state.emotion.fear,rest:state.needs.rest,arousal:state.mood.arousal}
  useEffect(()=>{
    if(!running) return
    if(cursor>=steps.length){run(false);return}
    const timer=window.setTimeout(()=>seek(cursor+1),700)
    return ()=>window.clearTimeout(timer)
  },[running,cursor,steps])
  function move(n:number){run(false);seek(n);sample(undefined)}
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
      if(next.revision!==recipe.revision) throw Error()
      update(next)
      tell('已读取合成时间轴。')
    } catch {tell('无法载入。请检查版本、角色、数值和事件。')}
  }
  return <>
    <div className="mind-row">
      {(Object.keys(examples) as (keyof typeof examples)[]).map(key=>
        <button key={key} type="button" onClick={()=>update({...scenario(key),revision:recipe.revision})}>{examples[key]}</button>)}
    </div>
    <div className="mind-controls">
      <label>角色数<select value={size} onChange={e=>{
        const n=+e.target.value
        update({...script,size:n,steps:steps.map(row=>actors.indexOf(row.who)<n?row:{...row,who:'A'})})
      }}>{[1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
      <NumberField label="随机种子" value={seed} max={2147483647} set={seed=>update({...script,seed})}/>
    </div>
    <details>
      <summary>角色初值和双向信任</summary>
      <div className="mind-controls">
        <label>编辑角色<select value={actor} onChange={e=>choose(e.target.value as Actor)}>{cast.map(id=><option key={id}>{id}</option>)}</select></label>
        {fields.map(key=>values[key]!==undefined && <NumberField label={inputs[key]} key={key} value={values[key]!}
          set={n=>patch({[key]:n})}/>)}
        {cast.filter(k=>k!==actor).map(key=><NumberField label={actor+' → '+key+' 信任（-1 未知）'} key={key}
          min={-1} value={initial[actor]?.trust?.[key]??-1}
          set={n=>patch({trust:{...initial[actor]?.trust,[key]:n<0?undefined:n}})}/>)}
      </div>
    </details>
    <details>
      <summary>编辑时间轴 · {steps.length}/64</summary>
      {steps.map((item,i)=>{
        const replace=(patch:Partial<Step>)=>modify(i,1,{...item,...patch})
        return <fieldset className="mind-option" key={i}>
          <legend>第 {i+1} 步</legend>
          <div className="mind-controls">
            <NumberField label="等待毫秒" value={item.waitMs} max={86400000} set={waitMs=>replace({waitMs})}/>
            <label>事件<select value={item.kind} onChange={e=>replace({kind:e.target.value as Step['kind']})}>
              {simulationKinds.map(k=><option value={k} key={k}>{names[k]}</option>)}
            </select></label>
            <label>角色<select value={item.who} onChange={e=>replace({who:e.target.value as Actor})}>
              {cast.map(k=><option key={k}>{k}</option>)}
            </select></label>
            {item.kind.startsWith('social.') && <label>对象<select value={item.peer} onChange={e=>replace({peer:e.target.value as Actor})}>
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
      <label>对照项<select value={contrast.field} onChange={e=>change({field:e.target.value as Contrast['field'],value:e.target.value==='halfLifeMs'?5000:90})}>
        {Object.entries(params).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
      <NumberField label="对照值" value={contrast.value} min={contrast.field==='halfLifeMs'?100:0}
        max={contrast.field==='halfLifeMs'?3600000:100} set={value=>change({...contrast,value})}/>
    </div>}
    <p>回放版本 {script.version} · 配方 {script.revision} · 内置目录 {script.catalogRevision} · 第 {cursor}/{steps.length} 步 · 虚拟时间 {left.at} ms</p>
    <input type="range" aria-label="定位步骤" min={0} max={steps.length} value={cursor} onChange={e=>move(+e.target.value)}/>
    <div className="mind-row">
      <button type="button" disabled={!steps.length} onClick={()=>{if(cursor===steps.length) move(0);run(!running)}}>{running?'暂停':'播放'}</button>
      <button type="button" onClick={()=>move(0)}>回到初值</button>
      <button type="button" disabled={cursor>=steps.length} onClick={()=>move(cursor+1)}>单步</button>
      <button type="button" disabled={cursor>=steps.length} onClick={()=>move(steps.length)}>快进至结尾</button>
      {right && (diff<0?<span>暂无分歧</span>:<button type="button" onClick={()=>move(diff+1)}>首次分歧 · 第 {diff+1} 步</button>)}
    </div>
    {!running && cursor>0 && <Suspense fallback={<small>读取片段…</small>}><Stage key={cursor} frame={left.frames[cursor-1]!}/></Suspense>}
    <div className="mind-comparison">
      <View recipe={recipe} title="基准" data={left}/>
      {right && <View recipe={right.recipe} title={'对照 · '+params[contrast.field]+' '+contrast.value} data={right}/>}
    </div>
    <details>
      <summary>角色 {actor} 的空闲机会 · 从当前步批量试算</summary>
      <div className="mind-row">
        <button type="button" onClick={()=>sample(batch(recipe,left.cast[actor]!.state,seed,false,1))}>试算一次</button>
        <button type="button" onClick={()=>sample(batch(recipe,left.cast[actor]!.state,seed,false))}>每次重置 100 次</button>
        <button type="button" onClick={()=>sample(batch(recipe,left.cast[actor]!.state,seed,true))}>连续生活 100 分钟</button>
      </div>
      {stats && <>
        <p>总计 {stats.counts.total} · 合格 {stats.counts.eligible} · 安静 {stats.counts.quiet} · 选中 {stats.counts.selected}
          {' · '}起播 {stats.counts.started} · 完成 {stats.counts.completed} · 中断 {stats.counts.interrupted}</p>
        {stats.rows.map(([key,row])=><p key={key}>{key} · 平均理论概率 {percent(row.expected)} · 实际 {row.actual}/{stats.counts.total}</p>)}
      </>}
    </details>
    {!snapshot && <details>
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

function View({recipe,title,data}:{recipe:PsychologyModule;title:string;data:ReturnType<typeof replay>}) {
  const frame=data.frames.at(-1)
  return <section aria-label={title}>
    <b>{title}</b>
    {Object.entries(data.cast).map(([key,guest])=><details key={key}>
      <summary>{key} · 恐惧 {number(guest.state.emotion.fear)} · 生气 {number(guest.state.emotion.anger)}</summary>
      <Readings state={guest.state} config={recipe}/>
      {Object.entries(guest.trust).map(([peer,v])=>v!==undefined&&<p key={peer}>{key} → {peer} 信任 {number(v)}</p>)}
    </details>)}
    {frame && <>
      <p>{frame.item.who} · {names[frame.item.kind]} · {reason(frame.status)}</p>
      {frame.touch && <p>次数 {frame.touch.count} · 生气率 {percent(frame.touch.anger)}{frame.touch.locked && ' · 已锁定'}
        {' '}{frame.touch.mood && moods[frame.touch.mood as Mood]}</p>}
      {frame.afterTrust!==undefined && <p>信任 {frame.beforeTrust??'未知'} → {frame.afterTrust}</p>}
      {frame.observation && <p>旁观 · {reason(frame.observation.reason)} {frame.observation.program}</p>}
      {frame.experience?.matches.map((row,i)=><p key={i}>{events[row.kind]} · 剩余 {row.remainingMs} ms · 修正 {number(row.contribution)}</p>)}
      {frame.detail && <Result value={frame.detail}/>}
    </>}
  </section>
}
