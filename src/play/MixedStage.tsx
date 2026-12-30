import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { petLabel, type Profile } from '../profiles/model'
import { sample, type Score } from './score'
import type { DemoPlayer } from './desktopDemo'
import { useScorePlayback } from './desktopScore'
import type { StagePlan } from './stagePlan'
import { propPosition, startStage, type Presented } from './stageSession'

interface Props {
  score: Score
  cast: Profile[]
  plan: StagePlan
  player?: DemoPlayer
  autoPlay: boolean
  close: () => void
  fallback: () => void
}

export function StageFailure({ message, fallback }: { message: string; fallback: () => void }) {
  return <div className="score-unavailable">
    <p role="alert">{message} 已停止同步预演，未更改精灵的显示设置。</p>
    <button type="button" onClick={fallback}>改用内置姿态和对白预演</button>
    <p>道具将按虚拟位置移动，不进行接点校准。</p>
  </div>
}

export function MixedStage({ score, cast, plan, autoPlay, close, fallback, player }: Props) {
  const stage = useRef<HTMLDivElement>(null)
  const prop = useRef<HTMLSpanElement>(null)
  const actors = useRef<HTMLCanvasElement[]>([])
  const session = useRef<ReturnType<typeof startStage> | undefined>(undefined)
  const [frame, show] = useState<Presented>()
  const [error, reject] = useState('')
  const [mirror, setMirror] = useState(() => cast.map(() => false))
  const [run, play] = useState<{ from: number } | undefined>(() => autoPlay ? { from: 0 } : undefined)
  const [round, replay] = useState(0)
  const token = useRef(0)
  const ready = !!frame && !error
  const ms = frame?.ms ?? 0
  useScorePlayback(player, cast, score, ms, !!run, round, ready, plan)
  useEffect(() => {
    const active = startStage(plan, actors.current, next => {
      // Keep captions and the single prop in the same paint as every actor.
      flushSync(() => show(next))
    }, reject)
    session.current = active
    const hide = () => {
      if (!document.hidden) return
      token.current++
      play(undefined)
      active.dispose()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      token.current++
      document.removeEventListener('visibilitychange', hide)
      active.dispose()
      session.current = undefined
    }
  }, [plan])

  useEffect(() => {
    if (!run || !ready) return
    const id = ++token.current
    const origin = performance.now() - run.from
    let next: number
    let previous = -Infinity
    const interval = plan.parts.some(p => p.cues[0]!.media.kind !== 'strip') ? 1000 / 24 : 0
    async function tick() {
      if (id !== token.current) return
      const elapsed = Math.max(0, Math.floor(performance.now() - origin))
      if (elapsed - previous >= interval || elapsed >= score.duration) {
        previous = elapsed
        await session.current?.seek(Math.min(elapsed, score.duration), true)
        if (id !== token.current) return
        if (elapsed >= score.duration) { play(undefined); return }
      }
      next = requestAnimationFrame(tick)
    }
    next = requestAnimationFrame(tick)
    return () => { if (id === token.current) token.current++; cancelAnimationFrame(next) }
  }, [ready, run, score.duration, plan])

  useLayoutEffect(() => {
    if (!frame?.prop || !stage.current || !prop.current) return
    const set = stage.current, item = prop.current
    function position() {
      const p = propPosition(frame!, set.getBoundingClientRect(),
        actors.current.map(c => c.getBoundingClientRect()), mirror)
      if (!p) return
      item.style.left = p.x + 'px'
      item.style.top = p.y + 'px'
    }
    position()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(position)
    observer.observe(set)
    return () => observer.disconnect()
  }, [frame, mirror])

  async function jump(at: number, resume = false) {
    const id = ++token.current
    play(undefined)
    await session.current?.seek(at)
    if (id === token.current && resume) { replay(n => n + 1); play({ from: at }) }
  }

  if (error) return <StageFailure message={error} fallback={fallback} />
  const { roles } = sample(score, ms)
  const step = score.steps.find(s => s.kind === 'prop' && s.atMs <= ms && ms < s.atMs + s.durationMs)
  const symbol = step?.prop ?? step?.id
  return <>
    <div ref={stage} className="score-set" aria-busy={!ready}>
      {cast.map((pet, i) => <div className="score-role" key={pet.id}>
        <div className="score-text">{ready && roles[i]?.message}</div>
        <canvas aria-label={petLabel(pet, cast)} width={156} height={156}
          ref={canvas => { if (canvas) actors.current[i] = canvas }}
          style={{ visibility: ready ? 'visible' : 'hidden', width: 156, transform: mirror[i] ? 'scaleX(-1)' : undefined }} />
        <bdi>{petLabel(pet, cast)}</bdi>
      </div>)}
      {!ready && <span role="status" className="score-loading">正在准备首帧和接点…</span>}
      {frame?.prop && <span ref={prop} className="score-prop score-anchor" aria-hidden="true">
        {symbol === 'plane' ? '➤' : symbol === 'cookie' ? '🍪' : symbol === 'star' ? '★' : '●'}
      </span>}
    </div>
    <div className="score-time">
      <input aria-label="预演进度" type="range" min={0} max={score.duration} value={ms}
        disabled={!ready} onChange={event => void jump(event.currentTarget.valueAsNumber)} />
      <span>{(ms / 1000).toFixed(2)} / {(score.duration / 1000).toFixed(2)} 秒</span>
    </div>
    <div className="score-tools">
      <button type="button" disabled={!ready}
        onClick={() => run ? void jump(ms) : ms === score.duration ? void jump(0, true) : play({ from: ms })}>
        {run ? '暂停' : ms && ms < score.duration ? '继续' : '播放'}</button>
      <button type="button" disabled={!ready} onClick={() => void jump(0, true)}>重播</button>
      {plan.flights.map(({ from, to }, i) => <span className="score-points" key={from.atMs}>
        <button type="button" disabled={!ready} onClick={() => void jump(from.atMs)}>第 {i + 1} 次放手</button>
        <button type="button" disabled={!ready} onClick={() => void jump(to.atMs)}
          aria-label={plan.flights.length > 1 ? `第 ${i + 1} 次接住` : undefined}>接住</button>
      </span>)}
      <button type="button" onClick={close}>停止预演</button>
    </div>
    <p>静音同步预演 · {player ? '桌面按角色分工播放，交接轨迹仅在小屋显示。' : '仅使用舞台坐标。'}{plan.flights.length > 0 && '道具沿当前形象接点移动。'}</p>
    {frame && <details className="score-measure">
      <summary>临时镜像与采样记录</summary>
      {frame.poses.map(pose => <label key={pose.slot}>
        <input type="checkbox" checked={mirror[pose.slot]}
          onChange={() => setMirror(rows => rows.map((value, i) => i === pose.slot ? !value : value))} />
        镜像 <bdi>{petLabel(cast[pose.slot]!, cast)}</bdi> · {pose.kind.toUpperCase()}
        {pose.frame !== undefined && ' 第 ' + pose.frame + ' 帧'} · 源 {Math.round(pose.sourceMs)} ms
      </label>)}
      {frame.measurements.map((m, i) => <p key={i}>
        <bdi>{petLabel(cast[m.slot]!, cast)}</bdi> · {m.marker} · 目标 {m.expected} ms ·
        提交 {Math.round(m.submitted)} ms · 偏差 {Math.round(m.submitted - m.expected)} ms · 源 {Math.round(m.source)} ms
      </p>)}
      <p>计划 {ms} ms · 提交 {Math.round(ms + frame.delayMs)} ms · 准备耗时 {Math.round(frame.delayMs)} ms。
        此处记录同步提交时刻，实际屏幕显示延迟需另行测量。</p>
    </details>}
  </>
}
