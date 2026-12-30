import { invoke } from '@tauri-apps/api/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { petLabel, type Profile } from '../../profiles/model'
import { demoQuery, fits, initialFilters, type DemoEntry } from '../demoCatalog'
import { previewEntry, useDemoDirectory } from '../DemoLibrary'
import { arrange, type Program } from './compose'
import { startOutput, type Output, type Session } from './clock'
import './live.css'

export function LiveSource({ pets }: { pets: Profile[] }) {
  const [open, toggle] = useState(false)
  return <section className="live-source">
    <button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
      {open ? '关闭直播预览并停止输出' : 'OBS 直播预览'}</button>
    {open && <SelectProgram pets={pets} />}
  </section>
}

function SelectProgram({ pets }: { pets: Profile[] }) {
  const [selected, select] = useState<string[]>([])
  const [choice, choose] = useState('')
  const [output, change] = useState<Output>({ width: 960, height: 540, fps: 12, captions: false, loop: true })
  const cast = selected.flatMap(id => pets.find(pet => pet.id === id) ?? [])
  const identity = JSON.stringify(cast.map(p => [p.id, p.revision, p.generation, p.appearance, p.packId, p.modelSettings]))
  const { snapshot, loading, failed, retry } = useDemoDirectory(identity)
  const entries = demoQuery(snapshot, { entry: 'demo', revision: snapshot.revision, filters: initialFilters,
    favorites: new Set(), checked: new Map(), linked: false, cast })
    .filter(e => !e.controller && !e.item?.reason && fits(e, cast.length))
  const entry = entries.find(e => e.key === choice)
  useLayoutEffect(() => {
    if (cast.length !== selected.length) {
      select(cast.map(p => p.id))
      choose('')
    }
  }, [selected.length, cast])
  return <>
    <p>只输出透明舞台。默认静音，不读取桌面、私聊或工作状态。改动角色、节目或输出选项会停止当前直播源。</p>
    <fieldset>
      <legend>选一至三只原件，按勾选顺序出场</legend>
      {pets.map(p => <label key={p.id}><input type="checkbox" checked={selected.includes(p.id)}
        disabled={cast.length === 3 && !selected.includes(p.id)}
        onChange={e => {
          select(e.target.checked ? [...selected, p.id] : selected.filter(id => id !== p.id))
          choose('')
        }} /><bdi>{petLabel(p, pets)}</bdi></label>)}
      {!pets.length && <p>请先启用精灵。</p>}
    </fieldset>
    <div className="live-options">
      <label>已发布节目<select value={entry?.key ?? ''} disabled={!cast.length || loading || failed}
        onChange={e => choose(e.target.value)}>
        <option value="">请选择节目</option>
        {entries.map(e => <option key={e.key} value={e.key}>{e.label} · {e.item?.sourceId ?? '星邮局'}</option>)}
      </select></label>
      <label>透明画布<select value={output.width} onChange={e => {
        const width = Number(e.target.value)
        change({ ...output, width, height: width * 9 / 16 })
      }}>{[640, 960, 1280].map(w => <option key={w} value={w}>{w} × {w * 9 / 16}</option>)}</select></label>
      <label>帧率上限<select value={output.fps} onChange={e => change({ ...output, fps: Number(e.target.value) })}>
        {[8, 12, 24].map(fps => <option key={fps} value={fps}>{fps} 帧/秒</option>)}</select></label>
      <label><input type="checkbox" checked={output.loop} onChange={e => change({ ...output, loop: e.target.checked })} />循环</label>
      <label><input type="checkbox" checked={output.captions}
        onChange={e => change({ ...output, captions: e.target.checked })} />显示节目公开对白</label>
    </div>
    {failed && <button type="button" onClick={retry}>重新读取已发布节目</button>}
    {entry && !failed && !loading && <Inspect key={JSON.stringify([entry.key, identity, snapshot.revision, output])}
      entry={entry} cast={cast} output={output} revision={snapshot.revision} />}
  </>
}

function Inspect({ cast, entry, revision, output }: { cast: Profile[]; entry: DemoEntry; revision: number; output: Output }) {
  const [program, prepared] = useState<Program>()
  const [reason, reject] = useState('')
  useEffect(() => {
    let active = true
    void previewEntry(entry, cast, revision).then(result => {
      if (!active) return
      if (!result.score) return reject(result.details.join(' ') || '当前选角无法表演这个节目。')
      const plan = arrange(result.score, cast)
      prepared({ ...plan, diagnostics: [...result.details, ...plan.diagnostics] })
    }).catch(e => { if (active) reject(e instanceof Error ? e.message : '无法核对节目。') })
    return () => { active = false }
  }, [entry.key, revision])
  if (reason) return <p role="alert">{reason}</p>
  if (!program) return <p role="status">核对角色和动作片段…</p>
  return <Surface program={program} revision={revision} output={output} />
}

async function release(session: Session) {
  try { await invoke('stop_broadcast', { id: session.id }) } catch { /* Native heartbeat also expires. */ }
}

export function Surface({ program, revision, output }: { program: Program; revision: number; output: Output }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [permits, permit] = useState<string[]>([])
  const [confirmed, confirm] = useState(false)
  const [ready, mark] = useState(false)
  const [preview, rehearse] = useState(true)
  const [session, set] = useState<Session>()
  const [watching, viewer] = useState(false)
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const epoch = useRef(0)
  const owner = useRef<Session | undefined>(undefined)
  const allowed = confirmed && program.cast.every(p => permits.includes(p.id))

  function retire() {
    epoch.current++
    if (owner.current) void release(owner.current)
    owner.current = undefined
    canvas.current?.getContext('2d')?.clearRect(0, 0, output.width, output.height)
  }
  function stop(reason = '') {
    retire()
    wait(false)
    set(undefined)
    viewer(false)
    rehearse(false)
    mark(false)
    report(reason)
  }

  useLayoutEffect(() => {
    const hidden = () => { if (document.hidden && !owner.current) stop('小屋已隐藏，已释放预览画布。') }
    const leave = () => stop()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leave)
      retire()
    }
  }, [])

  useLayoutEffect(() => {
    if (!canvas.current || (!preview && !watching)) return
    return startOutput(canvas.current, program, output, session, () => mark(true), stop)
  }, [program, output, preview, watching, session])

  useEffect(() => {
    if (!session) return
    let timer: number
    async function poll(active: Session) {
      try {
        const present = await invoke<boolean>('broadcast_status', { id: active.id })
        if (owner.current !== active) return
        viewer(present)
        timer = window.setTimeout(() => void poll(active), 450)
      } catch { if (owner.current === active) stop('直播源已失效，请重新预览。') }
    }
    void poll(session)
    return () => window.clearTimeout(timer)
  }, [session])

  async function launch() {
    if (!allowed || busy || !ready) return
    retire()
    const token = epoch.current
    wait(true)
    report('')
    rehearse(false)
    viewer(false)
    set(undefined)
    try {
      const active = await invoke<Session>('start_broadcast', { setup: {
        width: output.width, height: output.height, fps: output.fps, catalog: revision, confirmed,
        actors: program.cast.map(p => ({ id: p.id, revision: p.revision, allowed: permits.includes(p.id) })),
      } })
      if (token !== epoch.current) return void release(active)
      owner.current = active
      set(active)
      wait(false)
    } catch {
      if (token === epoch.current) stop('无法启动本机直播源，请核对角色和节目。')
    }
  }

  return <div className="live-preview">
    <canvas ref={canvas} aria-label="透明直播舞台" width={output.width} height={output.height} />
    <div>
      <strong>{program.score.title} · {Math.round(program.score.duration / 100) / 10} 秒</strong>
      <details open><summary>实际替代、角色和素材声明</summary>
        {program.diagnostics.map((text, i) => <p key={i}>{text}</p>)}
      </details>
      {output.captions && <details><summary>核对公开对白</summary>
        {program.score.steps.filter(step => step.kind === 'dialogue').map((step, i) =>
          <p key={i}>{step.text ?? program.score.lines[step.id]}</p>)}
      </details>}
      <p>逐一核对作品、角色、模型和贴图的直播许可。禁播或许可不明的素材请勿使用。</p>
      {program.cast.map(p => <label key={p.id}>
        <input type="checkbox" checked={permits.includes(p.id)} onChange={e => {
          if (!e.target.checked) stop()
          permit(e.target.checked ? [...permits, p.id] : permits.filter(id => id !== p.id))
        }} />允许直播 <bdi>{petLabel(p, program.cast)}</bdi></label>)}
      <label><input type="checkbox" checked={confirmed} onChange={e => {
        if (!e.target.checked) stop()
        confirm(e.target.checked)
      }} />已核对替代效果、节目和对白的直播许可</label>
      {error && <p role="alert">{error}</p>}
      {session && <>
        <p role="status">{watching ? '正在输出' : '等待本机观众，已暂停渲染'}</p>
        <label>OBS 浏览器源地址<input type="text" value={session.url} readOnly autoComplete="off" spellCheck={false}
          onFocus={e => e.target.select()} /></label>
        <p>建议宽 {output.width}，高 {output.height}，{output.fps} 帧/秒。地址只在本机本场有效，勿分享。停止或退出小屋后失效。</p>
      </>}
      {!preview && !session && !busy && <button type="button" onClick={() => { report(''); rehearse(true) }}>重新预览</button>}
      <button type="button" disabled={!allowed || busy || !ready} onClick={() => void launch()}>
        {session ? '重建直播源' : '启动本机直播源'}</button>
      {(busy || !!session || preview) && <button type="button" onClick={() => stop()}>
        {preview ? '停止预览' : '停止直播源'}</button>}
    </div>
  </div>
}
