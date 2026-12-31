import { useState } from 'react'
import type { PsychologyModule } from '../config'
import { emotionKeys, traitKeys } from '../config'
import { clamp, eventKinds, initialState, type EventKind, type MindState } from '../engine'
import { emotions, events, traits } from './labels'
import { Readings, Result } from './Results'
import { trialStep, type TrialResult } from './runTrial'

export function NumberField({label, value, min = 0, max = 100, set}: {
  label: string; value: number; min?: number; max?: number; set: (value: number) => void
}) {
  return <label>{label}<input type="number" min={min} max={max} value={value}
    onChange={e => set(Math.round(clamp(e.currentTarget.valueAsNumber || 0, min, max)))}/></label>
}

export function Trial({config, copy}: {config: PsychologyModule; copy?: MindState}) {
  const [state, update] = useState(() => copy ?? initialState(config, 'solo'))
  const [kind, choose] = useState<EventKind>('lift.shake.confirmed')
  const [seed, setSeed] = useState(42)
  const [wait, setWait] = useState(0)
  const [trust, setTrust] = useState(0)
  const [known, setKnown] = useState(false)
  const [mode, setMode] = useState('ready')
  const [recent, setRecent] = useState<TrialResult[]>([])
  const [position, setPosition] = useState(0)
  function step() {
    const result = trialStep(state, config, {
      kind, waitMs: wait, seed, index: position, trust: known ? trust : undefined,
      blocked: mode === 'busy' ? 'busy' : undefined,
      resolve: mode === 'missing' ? () => undefined : undefined,
    })
    if (result.decision.draw !== undefined) setPosition(position + 1)
    setRecent([result, ...recent.slice(0, 5)])
    update(result.state)
  }
  return <section aria-label="单步试算">
    <p>此处只使用模拟事件和假设的素材状态。更改不会影响桌面、伙伴、语音或正式冷却。</p>
    <div className="mind-controls">
      <label>模拟事件<select value={kind} onChange={e => choose(e.target.value as EventKind)}>
        {eventKinds.map(key => <option value={key} key={key}>{events[key]}</option>)}
      </select></label>
      <NumberField label="推进时间（毫秒）" value={wait} max={86400000} set={setWait}/>
      <NumberField label="随机种子" value={seed} max={2147483647} set={n => {setSeed(n); setPosition(0)}}/>
      <label>执行条件<select value={mode} onChange={e => setMode(e.target.value)}>
        <option value="ready">假设素材齐全</option>
        <option value="missing">缺少素材</option>
        <option value="busy">正在忙碌</option>
      </select></label>
      <label><input type="checkbox" checked={known} onChange={e => setKnown(e.target.checked)}/>模拟对伙伴的信任</label>
      {known && <NumberField label="模拟信任值" value={trust} set={setTrust}/>}
    </div>
    <details>
      <summary>调整本次试算的性格和情绪</summary>
      <div className="mind-controls">
        {traitKeys.map(k => <NumberField key={k} label={'性格 · ' + traits[k]} value={state.traits[k]}
          set={v => update({...state, traits: {...state.traits, [k]: v}})}/>)}
        {emotionKeys.map(k => <NumberField key={k} label={'情绪 · ' + emotions[k]} value={state.emotion[k]}
          set={v => update({...state, emotion: {...state.emotion, [k]: v}})}/>)}
      </div>
    </details>
    <div className="mind-row">
      <button type="button" className="mind-primary" onClick={step}>运行一步</button>
      <button type="button" onClick={() => {
        update(copy ?? initialState(config, 'solo')); setRecent([]); setPosition(0)
      }}>重置试算</button>
      <span>虚拟时间 {state.at} ms</span>
    </div>
    <Readings state={state} config={config}/>
    <div aria-live="polite">{recent[0] && <Result value={recent[0]}/>}</div>
    {recent.length > 1 && <details>
      <summary>之前的试算 · 共保留最近 {recent.length} 步</summary>
      {recent.slice(1).map(row => <Result key={row.trace.traceId} value={row}/>)}
    </details>}
  </section>
}
