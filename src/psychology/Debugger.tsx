import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Profile } from '../profiles/model'
import { queryCatalog } from '../appearance/catalog'
import example from '../../schemas/psychology/slow-warmup.json'
import type { PsychologyModule } from './config'
import type { Snapshot } from './repository'
import { resolvePsychology } from './resolve'
import { type MindState } from './engine'
import { projectRuntime, clearTraces, readMindState, type MindSnapshot } from './live'
import { Readings } from './debugger/Results'
import { Replay } from './debugger/Replay'
import { Trial } from './debugger/Trial'
import { trialCopy } from './debugger/runTrial'
import { Traces } from './debugger/Traces'
import './debugger/debugger.css'

export interface DebuggerProps {
  pet: Profile
  visible: boolean
  snapshot: Snapshot
  onEdit?: () => void
}

export function PsychologyDebugger(props: DebuggerProps) {
  if (!props.visible) return null
  const {pet, snapshot} = props
  return <Inspector key={[pet.id, pet.revision, snapshot.revision, snapshot.enabled].join(':')} {...props}/>
}

function Inspector({pet, snapshot, onEdit}: DebuggerProps) {
  const config = resolvePsychology(snapshot)?.module
  const [display, setDisplay] = useState<MindSnapshot>()
  const [catalog, setCatalog] = useState<number>()
  const [refresh, retry] = useState(0)
  const [frozen, freeze] = useState(false)
  const [notice, tell] = useState('')
  const [mode, change] = useState<'live' | 'trial' | 'replay'>('live')
  const [copy, setCopy] = useState<MindState>()
  const enabled = !!config
  useEffect(() => {
    if (!enabled || frozen || mode !== 'live') return
    let active = true, latest = 0
    let stop: (() => void) | undefined
    function read() {
      const request = ++latest
      void readMindState(pet.id).then(row => {
        if (!active || latest !== request) return
        if (row.revision !== snapshot.revision || row.state && row.state.owner !== pet.id) {
          setDisplay(undefined)
          tell(isTauri() ? '配置已变，请重新读取本只设置。' : '网页预览没有正式运行状态，可使用隔离试算。')
          return
        }
        setDisplay(row)
        tell('')
      }, () => { if (active && latest === request) tell('暂时无法读取现场状态，请重试。') })
    }
    if (isTauri() && snapshot.local.tracking) {
      void listen<string>('psychology-state-changed', e => {
        if (active && (!e.payload || e.payload === pet.id)) read()
      }).then(unsubscribe => {
        if (!active) unsubscribe()
        else { stop = unsubscribe; read() }
      }, () => { if (active) tell('自动更新不可用，可手动刷新。') })
    }
    read()
    void queryCatalog({entry: 'rule', slots: 1}).then(value => {
      if (active) setCatalog(value.revision)
    }, () => { if (active) setCatalog(undefined) })
    return () => { active = false; stop?.() }
  }, [enabled, frozen, mode, refresh, pet.id, snapshot.revision, snapshot.local.tracking])
  const state = config && display && (display.state || !!display.transitions?.length) && projectRuntime(display, config, pet.id)
  return <section aria-label="心理状态调试器" className="mind-debug">
    <strong>心理状态调试器 · {pet.name}</strong>
    <p>原件 {pet.id} · 形象 {pet.packId ?? pet.appearance} · 配置 {snapshot.revision} · 动作目录 {catalog ?? '未读取'}</p>
    <div className="mind-row">
      <button type="button" aria-pressed={mode === 'live'} onClick={() => change('live')}>现场只读</button>
      <button type="button" aria-pressed={mode === 'trial'} onClick={() => change('trial')}>隔离试算</button>
      <button type="button" aria-pressed={mode === 'replay'} onClick={() => change('replay')}>时间轴与对照</button>
      {onEdit && <button type="button" onClick={onEdit}>编辑心理配置</button>}
    </div>
    {mode === 'live' ? (!config ? <p>本只未启用心理系统。可先用慢热小白示例试算。</p> : <>
      <div className="mind-row">
        <button type="button" onClick={() => freeze(!frozen)}>{frozen ? '继续更新' : '冻结视图'}</button>
        <button type="button" disabled={frozen} onClick={() => retry(n => n+1)}>刷新现场</button>
        {state && <button type="button" onClick={() => {
          setCopy(trialCopy(state, config)); change('trial')
        }}>复制脱敏数值到试算</button>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {state ? <>
        <p>状态 {state.version} · 取样 {state.at} ms{frozen && ' · 视图已冻结，桌面仍在运行'}</p>
        <Readings state={state} config={snapshot.module!} snapshot={snapshot}/>
      </> : !notice && <p>{display ? '尚未收到有效事件。' : '正在读取…'}</p>}
      {snapshot.local.tracking ? <>
        <Traces rows={display?.traces ?? []}/>
        <button type="button" disabled={frozen || !display?.traces.length}
          onClick={() => void clearTraces(pet.id).then(() => retry(n => n+1), () => tell('记录未清除，请重试。'))}>
          清空本只现场记录
        </button>
      </> : <p>现场跟踪未开启。开启后只保留本次运行中最近 100 条记录。</p>}
    </>) : mode==='replay' ? <Replay config={config} snapshot={snapshot} copy={copy}/> : <>
      <p>{copy ? '已复制性格、情绪、心境和需求。未复制身份、关系、历史和冷却。'
        : config ? '从本只当前设置起步。' : '演示配方 · 慢热小白'}</p>
      <Trial config={config ?? example as PsychologyModule} copy={copy}/>
    </>}
  </section>
}
