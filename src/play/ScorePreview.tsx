import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Fairy, WardrobeFrame } from '../appearance/Fairy'
import { petLabel, type Profile } from '../profiles/model'
import { actionPose } from '../studio/scenes'
import { demoRoll, type DemoPlayer } from './desktopDemo'
import { useScorePlayback } from './desktopScore'
import { sample, type Score } from './score'
import { MixedStage, StageFailure } from './MixedStage'
import { stagePlan } from './stagePlan'
import './score.css'

interface Props {
  cast: Profile[]
  score: Score
  still: boolean
  close: () => void
  autoPlay?: boolean
  draftSource?: string
  player?: DemoPlayer
  notices?: Record<string, string>
}

export function ScorePreview({ cast, score, still, close, autoPlay = true, draftSource, player, notices }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    const hide = () => { if (document.hidden) close() }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [close])
  // Workbench edits can change a cut or contact without publishing a new
  // revision. Recheck the selected actions and release the previous session.
  const bindings = score.plans?.map(list => [...list].map(([id, plan]) => {
    const atom = score.atoms?.get(id)
    const model = plan.modelBinding
    return [id, score.sources?.get(id), atom?.durationMs, atom?.markers, plan.catalogRevision,
      plan.resolvedAction, plan.preferred, plan.candidates, plan.model?.type, plan.model?.assetId,
      plan.model?.view, model?.revision, model?.slots.find(slot => slot.action === id)]
  }))
  const key = JSON.stringify([score.title, score.duration, score.sourceId, score.steps, bindings,
    cast.map(p => [p.id, p.generation, p.revision, p.packId, p.modelSettings]), still])
  return <dialog className="editor codex score-preview" ref={modal} aria-labelledby="score-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="editor-heading">
      <h2 id="score-title">{score.title}</h2>
      <button type="button" aria-label="关闭预演" onClick={close}>×</button>
    </div>
    {player && <small aria-live="polite">{still ? '减动模式，仅小屋展示说明。' :
      cast.map(p => <span key={p.id}><bdi>{petLabel(p, cast)}</bdi> · {notices?.[p.id]}　</span>)}</small>}
    <PreviewBody key={key} cast={cast} score={score} still={still} close={close} autoPlay={autoPlay}
      draftSource={draftSource} player={draftSource ? undefined : player} />
  </dialog>
}

function PreviewBody(props: Props) {
  const { score, cast, still, close, autoPlay = true } = props
  const [simple, confirm] = useState(false)
  const [prepared] = useState(() => {
    if (still || !score.atoms || !score.plans) return
    const body = score.steps.filter(s => s.kind === 'body')
    const marked = body.some(s => s.marker || (s.action && score.atoms?.get(s.action)?.markers.length))
    const flight = score.steps.some(s => s.kind === 'prop' && s.slot === undefined)
    // Keep the ordinary, explicitly labelled legacy rehearsal for virtual
    // props, static poses and mixed built-in casts that make no contact claim.
    if (!body.length || !marked && (flight || !body.every(s => {
      const p = s.action && s.slot !== undefined && score.plans?.[s.slot]?.get(s.action)
      return p && (p.modelBinding || p.candidates.some(c => c.kind === 'strip'))
    }))) return
    try { return stagePlan(score, cast) } catch (e) {
      return e instanceof Error ? e : Error('无法核对角色动作。')
    }
  })
  if (still) {
    const lines = score.steps.filter(s => s.kind === 'dialogue' && s.slot !== undefined)
    const keys = lines.length ? lines : score.steps.filter(s => s.kind === 'body' && s.slot !== undefined)
    keys.sort((a, b) => a.atMs - b.atMs)
    return <div className="score-reduced">
      <p>减动模式 · 以关键对白和动作说明代替连续画面，不播放声音或移动道具。</p>
      <ol>{keys.map((s, i) => <li key={i}>
        <bdi>{petLabel(cast[s.slot!]!, cast)}</bdi>
        {s.text || score.lines[s.id]
          || (s.action && score.atoms?.get(s.action)?.name) || s.action || s.id}
      </li>)}</ol>
      <button type="button" onClick={close}>停止预演</button>
    </div>
  }
  if (simple) return <Ordinary {...props} player={undefined} autoPlay={false} score={{ ...score, seekable: false }}
    cast={cast.map(p => ({ ...p, packId: null, modelSettings: null }))} />
  if (!prepared) return <Ordinary {...props} />
  const fallback = () => confirm(true)
  return prepared instanceof Error ? <StageFailure message={prepared.message} fallback={fallback} />
    : <MixedStage player={props.player} plan={prepared} score={score} cast={cast} autoPlay={autoPlay} close={close} fallback={fallback} />
}

function Ordinary({ cast, score, still, close, autoPlay = true, draftSource, player }: Props) {
  const [ms, seek] = useState(0)
  const [origin, setOrigin] = useState(() => autoPlay && !still ? performance.now() : undefined)
  const [round, replay] = useState(0)
  const playing = origin !== undefined
  useEffect(() => {
    if (origin === undefined) return
    let next: number
    const tick = () => {
      const position = Math.max(0, Math.floor(performance.now() - origin))
      seek(Math.min(score.duration, position))
      if (position < score.duration) next = requestAnimationFrame(tick)
      else setOrigin(undefined)
    }
    next = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(next)
  }, [origin, score.duration])
  function jump(at: number) {
    setOrigin(undefined)
    seek(at)
  }
  function restart() {
    seek(0)
    replay(r => r + 1)
    setOrigin(performance.now())
  }
  useScorePlayback(player, cast, score, ms, playing, round)
  const frame = sample(score, ms)
  const { prop } = frame
  const stops = score.seekable === false ? [] : score.steps.filter(s => s.kind === 'prop' && s.slot === undefined)
  return <>
    <div className="score-set">
      {cast.map((pet, i) => {
        const role = frame.roles[i]!
        const action = role.body?.action
        const sourceId = action && score.sources?.get(action) || score.sourceId
        // Unpublished edits cannot be re-read from the live catalog. Keep the
        // exact native plan for this role, including static and video cues.
        const plan = action && draftSource && sourceId === draftSource ? score.plans?.[i]?.get(action) : undefined
        return <div className="score-role" key={pet.id}>
          <div className="score-text">{role.message}</div>
          {plan && pet.packId && action ? <WardrobeFrame key={round + '/' + role.body?.atMs}
            plan={plan} action={action} instanceId={pet.id} sourceId={sourceId} round={round}
            size={156} revision={pet.generation} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            still={still || !playing} /> :
            <Fairy key={round} instanceId={pet.id} round={round}
            demoRoll={player ? demoRoll(round + (role.body?.atMs ?? 0)) : undefined}
            sourceId={sourceId} target="home" size={156} revision={pet.generation}
            packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            still={still || !playing} appearance={pet.appearance} pose={actionPose(role.action)} action={role.action} />}
          <bdi>{petLabel(pet, cast)}</bdi>
        </div>
      })}
      {prop && <span className="score-prop" aria-hidden="true" style={{
        left: (still ? .5 : prop.x) * 100 + '%', bottom: 32 + (still ? 0 : prop.lift * 24) + '%',
      }}>{prop.id === 'plane' ? '➤' : prop.id === 'cookie' ? '🍪' : '★'}</span>}
    </div>
    <div className="score-time">
      {score.seekable !== false && <input aria-label="预演进度" type="range" min={0} max={score.duration} value={ms}
        onChange={event => jump(event.currentTarget.valueAsNumber)} />}
      <span>{(ms / 1000).toFixed(1)} / {(score.duration / 1000).toFixed(1)} 秒</span>
    </div>
    <div className="score-tools">
      <button type="button" onClick={() => playing ? jump(ms) : ms === score.duration ? restart()
        : setOrigin(performance.now() - ms)}>{playing ? '暂停' : ms && ms < score.duration ? '继续' : '播放'}</button>
      <button type="button" onClick={restart}>重播</button>
      {stops.map((step, index) => <button key={step.atMs} type="button" onClick={() => jump(step.atMs)}>
        第 {index + 1} 次交接</button>)}
      <button type="button" onClick={close}>停止预演</button>
    </div>
    <p>{player ? '静音演示 · 桌面按角色分工播放，背景和飞行轨迹仅在小屋显示。'
      : '静音预演 · 仅在小屋内播放。'}道具按虚拟位置演示，画面依形象可用动作显示。</p>
  </>
}
