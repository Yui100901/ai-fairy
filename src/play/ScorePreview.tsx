import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { petLabel, type Profile } from '../profiles/model'
import { actionPose } from '../studio/scenes'
import { sample, type Score } from './score'
import './score.css'

interface Props {
  cast: Profile[]
  score: Score
  still: boolean
  close: () => void
  autoPlay?: boolean
}

export function ScorePreview({ cast, score, still, close, autoPlay = true }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [ms, seek] = useState(0)
  const [origin, setOrigin] = useState(() => autoPlay && !still ? performance.now() : undefined)
  const [round, replay] = useState(0)
  const playing = origin !== undefined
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
  const frame = sample(score, ms)
  const { prop } = frame
  const stops = score.seekable === false ? [] : score.steps.filter(s => s.kind === 'prop' && s.slot === undefined)
  return <dialog className="editor codex score-preview" ref={modal} aria-labelledby="score-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="editor-heading">
      <h2 id="score-title">{score.title}</h2>
      <button type="button" aria-label="关闭预演" onClick={close}>×</button>
    </div>
    <div className="score-set">
      {cast.map((pet, i) => {
        const role = frame.roles[i]!
        return <div className="score-role" key={pet.id}>
          <div className="score-text">{role.message}</div>
          <Fairy key={round} instanceId={pet.id} round={round}
            sourceId={role.body?.action && score.sources?.get(role.body.action) || score.sourceId} target="home" size={156} revision={pet.generation}
            packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            still={still || !playing} appearance={pet.appearance} pose={actionPose(role.action)} action={role.action} />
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
    <p>静音预演 · 仅在小屋内播放。道具按虚拟位置演示，画面依形象可用动作显示。</p>
  </dialog>
}
