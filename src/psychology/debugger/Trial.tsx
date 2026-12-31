import { useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import type { PsychologyModule } from '../config'
import { emotionKeys, traitKeys } from '../config'
import type { Snapshot } from '../repository'
import { scenario, simulationKinds, step, type Actor, type Outcome, type Frame, type Step } from './timeline'
import { emotions, simulationEvents, traits, reason } from './labels'
import { Readings, Result } from './Results'
import { simulationSettings, unavailable, useSimulation, type Numeric, type Readout, type TrialStep } from './runTrial'

export function NumberField({label, value, min = 0, max = 100, set}: {
  label: string; value: number; min?: number; max?: number; set: (value: number) => void
}) {
  return <label>{label}<input type="number" min={min} max={max} value={value}
    onChange={e => set(Math.round(Math.min(max,Math.max(min,e.currentTarget.valueAsNumber || 0))))}/></label>
}

export function Trial(props: {config: PsychologyModule; copy?: Numeric; snapshot?: Snapshot}) {
  return isTauri() ? <NativeTrial {...props}/> : <p role="status">{unavailable}</p>
}

function NativeTrial({config,copy,snapshot}: {config: PsychologyModule; copy?: Numeric; snapshot?: Snapshot}) {
  const [state, update] = useState<Readout>()
  const [patch, edit] = useState<Numeric>({})
  const [steps, setSteps] = useState<TrialStep[]>([])
  const {simulate, cancel, pending, error} = useSimulation()
  const [kind, choose] = useState<Step['kind']>('lift.shake.confirmed')
  const [seed, setSeed] = useState(42)
  const [wait, setWait] = useState(0)
  const [trust, setTrust] = useState(0)
  const [peer, setPeer] = useState<Actor>('B')
  const [targeted, target] = useState(false)
  const [known, setKnown] = useState(false)
  const [mode, setMode] = useState('ready')
  const [recent, setRecent] = useState<Frame[]>([])
  function reset() {
    cancel()
    edit({})
    setSteps([])
    update(undefined)
    setRecent([])
  }
  function run() {
    const outcome:Outcome = mode==='busy'||mode==='missing' ? mode : 'complete'
    const next = [...steps,{...step(kind,wait,'A',peer,outcome),targeted:kind==='touch.soothe.confirmed'&&targeted,patch,trust:known?trust:undefined}]
    const script = {...scenario('blank'),revision:config.revision,steps:next,seed,size:3}
    simulate({config,...simulationSettings(snapshot),script,until:next.length,copy,single:true}, ({pages})=>{
      const {left} = pages[0]!
      const result = left.frame
      if(result) setRecent([result,...recent.slice(0,5)])
      setSteps(next)
      update(left.cast.A!.state)
      edit({})
    })
  }
  const base = state ?? copy
  return <section aria-label="单步试算">
    <p>单宠试算只使用内置身体动作，不检测自制资源或真实设备。更改不会影响桌面、伙伴、语音或正式冷却。</p>
    <fieldset disabled={pending} className="mind-controls">
      <label>模拟事件<select value={kind} onChange={e => choose(e.target.value as Step['kind'])}>
        {simulationKinds.map(key => <option value={key} key={key}>{simulationEvents[key]}</option>)}
      </select></label>
      {kind==='touch.soothe.confirmed' && <label>
        <input type="checkbox" checked={targeted} onChange={e=>target(e.target.checked)}/>指定合成来源
      </label>}
      {(kind.startsWith('social.')||kind==='touch.soothe.confirmed'&&targeted) && <label>来源
        <select value={peer} onChange={e=>setPeer(e.target.value as Actor)}><option>B</option><option>C</option></select>
      </label>}
      <NumberField label="推进时间（毫秒）"  value={wait} max={86400000} set={setWait}/>
      <NumberField label="随机种子" value={seed} max={2147483647} set={n => {setSeed(n); reset()}}/>
      <label>执行条件<select value={mode} onChange={e => setMode(e.target.value)}>
        <option value="ready">内置单宠动作可用</option>
        <option value="missing">缺少素材</option>
        <option value="busy">正在忙碌</option>
      </select></label>
      <label><input type="checkbox" checked={known} onChange={e => setKnown(e.target.checked)}/>模拟对伙伴的信任</label>
      {known && <NumberField label="模拟信任值" value={trust} set={setTrust}/>}
    </fieldset>
    <details>
      <summary>调整本次试算的性格和情绪</summary>
      <fieldset disabled={pending} className="mind-controls">
        {traitKeys.map(k => <NumberField key={k} label={'性格 · ' + traits[k]} value={patch.traits?.[k] ?? base?.traits?.[k] ?? snapshot?.local.traits?.[k] ?? config.traits?.[k] ?? 50}
          set={v => edit({...patch, traits: {...patch.traits, [k]: v}})}/>)}
        {emotionKeys.map(k => <NumberField key={k} label={'情绪 · ' + emotions[k]} value={patch.emotion?.[k] ?? base?.emotion?.[k] ?? config.response?.[k]?.baseline ?? 0}
          set={v => edit({...patch, emotion: {...patch.emotion, [k]: v}})}/>)}
      </fieldset>
    </details>
    <div className="mind-row">
      <button type="button" className="mind-primary" disabled={pending || steps.length>=64} onClick={run}>运行一步</button>
      <button type="button" onClick={reset}>重置试算</button>
      {pending && <button type="button" onClick={cancel}>取消试算</button>}
      <span>虚拟时间 {state?.at ?? 0} ms · {steps.length}/64 步</span>
    </div>
    {error && <p role="alert">{error}</p>}
    {state && <Readings state={state} config={config}/>}
    <div aria-live="polite">{recent[0] && <TrialFrame frame={recent[0]}/>}</div>
    {recent.length > 1 && <details>
      <summary>之前的试算 · 共保留最近 {recent.length} 步</summary>
      {recent.slice(1).map((frame,i) => <TrialFrame key={steps.length-i} frame={frame}/>)}
    </details>}
  </section>
}

function TrialFrame({frame}:{frame:Frame}) {
  return <>
    <p>{frame.at} ms · {simulationEvents[frame.item.kind]} · {reason(frame.status)}</p>
    {frame.detail && <Result value={frame.detail}/>}
  </>
}
