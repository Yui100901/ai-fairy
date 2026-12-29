import { useCallback, useLayoutEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { PetId, Builtin } from '../preview/model'
import { appNames, petLabel, type Profile } from '../profiles/model'
import type { Reaction } from '../pet/reactions'
import { labels, WorkBoard, type Phase } from './model'

interface Binding { petId: PetId; runtime: Builtin; generation: number }
export interface WorkApi {
  open: (binding: Binding) => Promise<string>
  poll: (code: string) => Promise<unknown[]>
  close: (code: string) => Promise<void>
}

const native: WorkApi | undefined = isTauri() ? {
  open: binding => invoke('open_work', { ...binding }),
  poll: code => invoke('poll_work', { code }),
  close: code => invoke('close_work', { code }),
} : undefined

type Change = (id: PetId, phase?: Phase, invite?: boolean) => void
type Effects = Partial<Record<PetId, Reaction>>
type Simulate = (task: number, phase: Phase) => void
type Demo = ReturnType<typeof useDemo>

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
  return { targets, register }
}

export function useWork() {
  const demo = useDemo()
  const [effects, set] = useState<Effects>({})
  const change = useCallback<Change>((id, phase, invite) => {
    set(old => {
      const next: Reaction | undefined = phase ? { action: `work-${phase}`, invite } : undefined
      return !invite && old[id]?.action === next?.action ? old : { ...old, [id]: next }
    })
  }, [])
  return { effects, change, demo }
}

export function WorkDemo({ pets, demo, disabled }: { pets: Profile[]; demo: Demo; disabled?: boolean }) {
  const [task, choose] = useState(1)
  const missing = pets.filter(p => !demo.targets[p.id])
  const blocked = disabled || !pets.length || !!missing.length
  function send(phase: Phase) {
    if (blocked) return
    for (const pet of pets) demo.targets[pet.id]?.(task, phase)
  }
  return <div role="group" aria-label="工作状态模拟" className="work-demo">
    <div className="demo-row voice-install">
      <strong>工作状态模拟</strong>
      <select aria-label="模拟任务" disabled={blocked} value={task} onChange={e => choose(Number(e.currentTarget.value))}>
        <option value="1">任务一</option>
        <option value="2">任务二</option>
      </select>
      {(Object.keys(labels) as Phase[]).map(p =>
        <button key={p} type="button" disabled={blocked} onClick={() => send(p)}>{labels[p]}</button>)}
    </div>
    {!!missing.length && <p>请先在「提醒与状态 → 工作状态联动」为{missing.map(p => petLabel(p, pets)).join('、')}选择「模拟事件」并启用联动。</p>}
  </div>
}

interface RowProps { pet: Profile; api?: WorkApi; change: Change; register: Demo['register'] }
function Subscription({ pet, api, change, register, failed }: RowProps & { failed: () => void }) {
  const { id, runtime, generation } = pet
  const [code, opened] = useState('')
  const [received, seen] = useState(false)
  const [phase, show] = useState<Phase>()

  useLayoutEffect(() => {
    const board = new WorkBoard(Date.now())
    let closed = false
    let channel: string | undefined
    let expiry: number | undefined
    let due = Infinity
    let polling: number | undefined
    let unsubscribe: (() => void) | undefined

    function publish() {
      if (closed) return
      const now = Date.now()
      const next = board.current(now)
      show(next.phase)
      // A simulated result must never enlist an unselected desktop pet.
      if (api && (next.phase === 'done' || next.phase === 'failed') && board.takeResult(next.phase, now))
        change(id, next.phase, true)
      else change(id, next.phase)
      window.clearTimeout(expiry)
      due = next.expires
      if (Number.isFinite(due)) expiry = window.setTimeout(publish, due - now)
    }

    function resume() {
      // Timers can be suspended while wall-clock deadlines continue to pass.
      if (!document.hidden && Date.now() >= due) publish()
    }

    function stop() {
      if (closed) return
      closed = true
      unsubscribe?.()
      window.clearTimeout(expiry)
      window.clearTimeout(polling)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      change(id)
      if (channel) void api?.close(channel).catch(() => {})
    }

    function error() {
      if (closed) return
      stop()
      failed()
    }

    async function poll() {
      if (!api || !channel || closed) return
      try {
        const batch = await api.poll(channel)
        if (closed) return
        const now = Date.now()
        const accepted = board.accept(batch, now)
        if (accepted) seen(true)
        if (accepted || now >= due) publish()
        polling = window.setTimeout(poll, 1000)
      } catch { error() }
    }

    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    if (api && runtime !== 'unbound') {
      void api.open({ petId: id, runtime, generation }).then(value => {
        if (closed) return api.close(value)
        channel = value
        opened(value)
        void poll()
      }).catch(error)
    } else {
      unsubscribe = register(id, (task, phase) => {
        if (closed) return
        const now = Date.now()
        board.accept([{ task, at: now, kind: phase === 'thinking' ? 'begin' : phase }], now)
        publish()
      })
    }
    return stop
  }, [id, runtime, generation, api, change, failed, register])

  return <>
    <p role="status">{!api ? '模拟状态' : !code ? '正在打开…' : received ? '已收到本地状态' : '状态桥已打开，等待事件'}
      {' · '}{phase ? labels[phase] : '待机'}</p>
    {api && code && <p>本次接入码 <code>{code}</code> · 关闭后失效。需由本机接入脚本投递，无法核验来源。</p>}
  </>
}

function Row({ pet, api, change, register, standalone }: RowProps & { standalone?: Demo }) {
  const [enabled, toggle] = useState(false)
  const [demo, preview] = useState(!api)
  const [error, mark] = useState(false)
  const failed = useCallback(() => {
    toggle(false)
    mark(true)
  }, [])
  return <section aria-label={pet.name + ' 工作状态'}>
    <div className="voice-head">
      <strong>{pet.name} · {appNames[pet.runtime]}</strong>
      <select aria-label={pet.name + ' 状态来源'} disabled={enabled} value={demo ? 'demo' : 'local'}
        onChange={e => preview(e.currentTarget.value === 'demo')}>
        {api && <option value="local">本地状态桥</option>}
        <option value="demo">模拟事件</option>
      </select>
      <label><input type="checkbox" checked={enabled} aria-label={pet.name + ' 工作状态联动'}
        onChange={e => { mark(false); toggle(e.currentTarget.checked) }} />启用联动</label>
    </div>
    {error && <p role="alert">工作状态桥已关闭，请重新开启。</p>}
    {enabled && <Subscription pet={pet} api={demo ? undefined : api} change={change} register={register} failed={failed} />}
    {enabled && demo && (standalone ? <WorkDemo pets={[pet]} demo={standalone} /> : <p>在「动作演示」中选择精灵并模拟任务。</p>)}
  </section>
}

export function WorkPanel({ pets, epochs, api = native, change, demo }: {
  pets: Profile[]; epochs: Partial<Record<PetId, number>>; api?: WorkApi; change: Change; demo?: Demo
}) {
  const local = useDemo()
  return <details className="voice-components">
    <summary>工作状态联动</summary>
    <p>暂不自动连接官方客户端。只接收匿名任务状态，不读取正文或代为审批。每次绑定或重启后需重新开启。</p>
    {pets.map(pet => {
      const source = pet.runtime === 'unbound' || (pet.runtime === 'dsh' && !pet.dshEnabled) ? undefined : api
      return <Row key={[pet.id, pet.runtime, pet.generation, epochs[pet.runtime], !!source].join('/')}
        register={(demo ?? local).register} standalone={demo ? undefined : local}
        pet={{ ...pet, name: petLabel(pet, pets) }} api={source} change={change} />
    })}
  </details>
}
