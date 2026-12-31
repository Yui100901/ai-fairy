import { useCallback, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { PetId } from '../preview/model'
import { appNames, petLabel, type Profile } from '../profiles/model'
import type { Reaction } from '../pet/reactions'
import { workEvents, type ReportPhase } from '../psychology/phases'
import { labels, type Phase, type WorkFeed, type WorkInput } from './model'
import { MappingPanel } from './MappingPanel'
import { details, type VisualCue } from './visual'
import { useSubscription, type WorkApi, type Observe } from './subscription'

export type { WorkApi } from './subscription'

const native: WorkApi | undefined = isTauri() ? {
  open: binding => invoke('open_work', { ...binding }),
  poll: code => invoke('poll_work', { code }),
  close: code => invoke('close_work', { code }),
} : undefined

type Change = (id: PetId, phase?: Phase, invite?: boolean, cue?: VisualCue) => void
type Effects = Partial<Record<PetId, Reaction>>
type Simulate = (task: number, phase: WorkInput) => void
type Demo = ReturnType<typeof useDemo>
interface Target { id: PetId; element: HTMLElement }

// Only move the controls. A subscription belongs to the workbench, so
// closing the editor (or opening another pet) does not retire its channel.
export function WorkTarget({ id, setTarget }: { id: PetId; setTarget: (next?: Target) => void }) {
  const attach = useCallback((element: HTMLDivElement | null) => {
    setTarget(element ? { id, element } : undefined)
  }, [id, setTarget])
  return <div ref={attach} />
}

// A subscription owns its board. Only an opted-in simulation exposes a local
// action to the demo tab, and rebinding or disabling it revokes that action.
function useDemo() {
  const [targets, set] = useState<Partial<Record<PetId, Simulate>>>({})
  const register = useCallback((id: PetId, run: Simulate) => {
    set(old => ({ ...old, [id]: run }))
    return () => set(old => {
      if (old[id] !== run) return old
      const next = { ...old }
      delete next[id]
      return next
    })
  }, [])
  const [feeds, update] = useState<Partial<Record<PetId, WorkFeed>>>({})
  const [offline, disconnected] = useState<Partial<Record<PetId, boolean>>>({})
  const observe = useCallback<Observe>((id, snapshot, failed) => {
    disconnected(old => {
      if (!!old[id] === !!failed) return old
      const next = { ...old }
      if (failed) next[id] = true
      else delete next[id]
      return next
    })
    update(old => {
      const next = { ...old }
      if (snapshot) next[id] = snapshot
      else delete next[id]
      return next
    })
  }, [])
  return { targets, register, feeds, offline, observe }
}

export function useWork() {
  const demo = useDemo()
  const [target, setTarget] = useState<Target>()
  const [effects, set] = useState<Effects>({})
  const change = useCallback<Change>((id, phase, invite, workCue) => {
    set(old => {
      const next: Reaction | undefined = phase ? { action: `work-${phase}`, invite, workCue } : undefined
      const prev = old[id]
      return !invite && prev?.action === next?.action && prev?.workCue?.atom === workCue?.atom &&
        prev?.workCue?.slot === workCue?.slot ? old : { ...old, [id]: next }
    })
  }, [])
  return { effects, change, demo, target, setTarget }
}

export function WorkDemo({ pets, demo, disabled, rehearse, onSimulation }: {
  pets: Profile[]; demo: Demo; disabled?: boolean; onSimulation?: () => void; rehearse?: (phase: Phase, count: number, detail?: keyof typeof details) => void
}) {
  const [task, choose] = useState(1)
  const missing = rehearse ? [] : pets.filter(p => !demo.targets[p.id])
  const blocked = disabled || !pets.length || !!missing.length
  function send(phase: WorkInput) {
    if (blocked) return
    if (rehearse) {
      const actual = Object.hasOwn(details, phase) ? 'busy' : phase as Phase
      const detail = phase !== actual ? phase as keyof typeof details : undefined
      return rehearse(actual, task, detail)
    }
    onSimulation?.()
    for (const pet of pets) demo.targets[pet.id]?.(task, phase)
  }
  return <div role="group" aria-label="工作状态模拟" className="work-demo">
    <div className="demo-row voice-install">
      <strong>工作状态模拟</strong>
      {rehearse ? <select aria-label="预演并发数" disabled={blocked} value={task} onChange={e => choose(Number(e.currentTarget.value))}>
        <option value="1">一项工作</option><option value="2">两项并行</option><option value="3">三项及以上</option>
      </select> : <select aria-label="模拟任务" disabled={blocked} value={task} onChange={e => choose(Number(e.currentTarget.value))}>
        <option value="1">任务一</option>
        <option value="2">任务二</option><option value="3">任务三</option>
      </select>}
      {(Object.keys(labels) as Phase[]).map(p =>
        <button key={p} type="button" disabled={blocked} onClick={() => send(p)}>{labels[p]}</button>)}
    </div>
    <details><summary>来源明确报告的活动</summary>
      <div className="demo-row">{(Object.keys(details) as (keyof typeof details)[]).map(key =>
        <button key={key} type="button" disabled={blocked} onClick={() => send(key)}>{details[key]}</button>)}</div>
    </details>
    {!!missing.length && <p>请先在「我的精灵 → 设置 → 互动 → 工作联动」为{missing.map(p => petLabel(p, pets)).join('、')}选择「模拟事件」并启用联动。</p>}
  </div>
}

interface SessionProps { reportPhase?: ReportPhase; pet: Profile; api?: WorkApi; change: Change; register: Demo['register']; observe: Observe }
function WorkSession({ pet, api, change, register, element, observe, roster, reportPhase }: SessionProps & { element?: HTMLElement; roster: Profile[] }) {
  useLayoutEffect(() => () => observe(pet.id), [observe, pet.id])
  const [enabled, toggle] = useState(false)
  const [demo, preview] = useState(!api)
  const [error, mark] = useState(false)
  const failed = useCallback(() => {
    toggle(false)
    mark(true)
  }, [])
  const { code, received, phase, count } = useSubscription({
    pet, api: demo ? undefined : api, change, register, failed, enabled, observe,
    phaseEvent:(stage,proof,allow) => reportPhase?.(pet,workEvents[stage],proof,allow),
  })
  if (!element) return null
  return createPortal(<section className="pet-fields" aria-label={pet.name + ' 工作状态'}>
    <h3>工作状态联动</h3>
    <label>状态来源
      <select aria-label={pet.name + ' 状态来源'} disabled={enabled} value={demo ? 'demo' : 'local'}
        onChange={e => preview(e.currentTarget.value === 'demo')}>
        {api && <option value="local">本地状态桥</option>}
        <option value="demo">模拟事件</option>
      </select>
    </label>
    <label>启用联动<input type="checkbox" checked={enabled} aria-label={pet.name + ' 工作状态联动'}
      onChange={e => { mark(false); toggle(e.currentTarget.checked) }} /></label>
    <p className="follow-note">{!demo && <>当前绑定 {appNames[pet.runtime]}。仅接收匿名任务状态，不读取正文或代为审批。</>}
      开关立即生效，关闭设置后继续联动，重启或换绑后需重新开启。</p>
    <MappingPanel id={pet.id} roster={roster} />
    {error && <p role="alert">工作状态桥已关闭，请重新开启。</p>}
    {enabled && <>
      <p role="status" className="follow-note">{demo ? '模拟状态' : !code ? '正在打开…' : received ? '已收到本地状态' : '状态桥已打开，等待事件'}
        {' · '}{phase ? labels[phase] : '待机'}{count > 0 && ' · ' + count + ' 项活动'}</p>
      {demo ? <p className="follow-note">在「动作演示」中选择精灵并模拟任务。</p>
        : code && <p className="follow-note">本次接入码 <code>{code}</code> · 关闭联动后失效。需由本机接入脚本投递，无法核验来源。</p>}
    </>}
  </section>, element)
}

export function supportsBridge(pet: Profile, api = native) {
  return !!api && pet.runtime !== 'unbound' && (pet.runtime !== 'dsh' || pet.dshEnabled)
}

export function WorkPanel({ pets, epochs, api = native, change, demo, target, reportPhase }: {
  reportPhase?: ReportPhase
  pets: Profile[]; epochs: Partial<Record<PetId, number>>; api?: WorkApi; change: Change; demo: Demo; target?: Target
}) {
  const enabled = pets.filter(pet => pet.enabled)
  return enabled.map(pet => {
    const source = supportsBridge(pet, api) ? api : undefined
    const element = target?.id === pet.id ? target.element : undefined
    return <WorkSession key={[pet.id, pet.runtime, pet.generation, epochs[pet.runtime], !!source].join('/')}
      roster={enabled} reportPhase={reportPhase} register={demo.register} observe={demo.observe} element={element} api={source} change={change}
      pet={element ? { ...pet, name: petLabel(pet, enabled) } : pet} />
  })
}
