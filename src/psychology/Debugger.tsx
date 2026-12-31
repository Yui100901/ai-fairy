import { useContext, useEffect, useLayoutEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Profile } from '../profiles/model'
import { queryCatalog } from '../appearance/catalog'
import example from '../../schemas/psychology/slow-warmup.json'
import type { PsychologyModule } from './config'
import type { Snapshot } from './repository'
import { clearTraces, readMindState, type MindSnapshot } from './bridge'
import { InspectionContext } from './inspection'
import { Readings } from './debugger/Results'
import { Replay } from './debugger/Replay'
import { Trial } from './debugger/Trial'
import { trialCopy, type Numeric } from './debugger/runTrial'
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
  const config = snapshot.enabled && !snapshot.problem ? snapshot.module ?? undefined : undefined
  const [display, setDisplay] = useState<MindSnapshot>()
  const [catalog, setCatalog] = useState<number>()
  const [refresh, retry] = useState(0)
  const [frozen, freeze] = useState(false)
  const [notice, tell] = useState('')
  const [mode, change] = useState<'live' | 'trial' | 'replay'>('live')
  const [copy, setCopy] = useState<Numeric>()
  const enabled = !!config
  const observe = useContext(InspectionContext)
  const [foreground, show] = useState(() => !document.hidden)
  useLayoutEffect(() => {
    const changed = () => show(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  // A freeze pauses only projected reads. Neither a refresh nor a new state
  // version replaces the page or replays any inputs.
  const live = foreground && mode === 'live' && enabled && !!display
  useLayoutEffect(() => {
    if (live) return observe?.({ id: pet.id, visualRevision: pet.revision, revision: snapshot.revision })
  }, [live, observe, pet.id, pet.revision, snapshot.revision])
  useEffect(() => {
    if (!foreground || !enabled || frozen || mode !== 'live') return
    if (!isTauri()) { tell('网页预览没有正式运行状态。'); return }
    let active = true, reading = false, again = false
    let stop: (() => void) | undefined
    function read() {
      if (reading) { again=true; return }
      reading=true
      void readMindState(pet.id).then(row => {
        if (!active) return
        if (row.revision !== snapshot.revision || row.state && (row.state.owner !== pet.id || row.state.revision !== snapshot.revision)) {
          setDisplay(undefined)
          tell('配置已变，请重新读取本只设置。')
          return
        }
        setDisplay(row)
        tell('')
      }, () => { if (active) { setDisplay(undefined); tell('暂时无法读取现场状态，请重试。') } }).finally(() => {
        reading=false
        if (active && again) { again=false; read() }
      })
    }
    if (snapshot.local.tracking) {
      void listen<string|null>('psychology-state-changed', e => {
        if (active && (!e.payload || e.payload === pet.id)) read()
      }).then(unsubscribe => {
        if (!active) unsubscribe()
        else { stop = unsubscribe; read() }
      }, () => { if (active) { tell('自动更新不可用，可手动刷新。');read() } })
    } else read()
    void queryCatalog({entry: 'rule', slots: 1}).then(value => {
      if (active) setCatalog(value.revision)
    }, () => { if (active) setCatalog(undefined) })
    return () => { active = false; stop?.() }
  }, [foreground, enabled, frozen, mode, refresh, pet.id, snapshot.revision, snapshot.local.tracking])
  const state = display?.state
  const [paging, setPaging] = useState(false)
  async function older() {
    if (paging || !display || display.cursor==null) return
    setPaging(true)
    try {
      const page=await readMindState(pet.id,display.cursor)
      if (page.revision!==snapshot.revision || page.version!==display.version ||
          page.state && (page.state.owner!==pet.id || page.state.revision!==snapshot.revision)) {
        tell('现场已更新，请刷新后重新翻页。')
        return
      }
      setDisplay(current=>current===display ?
        {...current,cursor:page.cursor,traces:[...page.traces,...current.traces].slice(-100)} : current)
    } catch { tell('没有读到更早的记录，请重试。') }
    finally { setPaging(false) }
  }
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
        <button type="button" disabled={!display && !frozen} onClick={() => freeze(!frozen)}>{frozen ? '继续更新' : '冻结视图'}</button>
        <button type="button" disabled={frozen} onClick={() => retry(n => n+1)}>刷新现场</button>
        {state && <button type="button" onClick={() => {
          setCopy(trialCopy(state)); change('trial')
        }}>复制脱敏数值到试算</button>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {state ? <>
        <p>状态 {state.version} · 取样 {state.at} ms{frozen && ' · 视图已冻结，桌面仍在运行'}</p>
        <Readings state={state} config={snapshot.module!} snapshot={snapshot}/>
      </> : !notice && <p>{display ? '尚未收到有效事件。' : '正在读取…'}</p>}
      {snapshot.local.tracking ? <>
        <Traces rows={display?.traces ?? []}/>
        {display?.cursor!=null && <button type="button" disabled={paging} onClick={()=>void older()}>读取更早记录</button>}
        <button type="button" disabled={frozen || !display?.traces.length}
          onClick={() => void clearTraces(pet.id).then(() => retry(n => n+1), () => tell('记录未清除，请重试。'))}>
          清空本只现场记录
        </button>
      </> : <p>现场跟踪未开启。开启后只保留本次运行中最近 100 条记录。</p>}
    </>) : mode==='replay' ? <Replay config={config} snapshot={snapshot} copy={copy}/> : <>
      <p>{copy ? '已复制性格、情绪、心境和需求。未复制身份、关系、历史和冷却。'
        : config ? '从本只当前设置起步。' : '演示配方 · 慢热小白'}</p>
      <Trial config={config ?? example as PsychologyModule} copy={copy} snapshot={config ? snapshot : undefined}/>
    </>}
  </section>
}
