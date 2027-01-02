import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { stripRange } from '../appearance/atomic'
import { ScorePreview } from './ScorePreview'
import { Fairy, WardrobeFrame } from '../appearance/Fairy'
import { duetName } from '../appearance/duetCatalog'
import { DuetClock, frameAt } from '../appearance/duetClock'
import type { Plan } from '../appearance/pack'
import { petLabel, type Profile } from '../profiles/model'
import { useDemoPlayback, type DemoPlayer, type Roles } from './desktopDemo'
import { animatedStrip, casting, placement, sheetTake, standardTake, stories, type Pair, type Plans, type Story, type Take } from './duets'
import './duetStage.css'

type Cast = { player?: DemoPlayer; notices?: Record<string, string>; initial?: number; pets: Profile[]; occupied: string[]; reduced: boolean; close: () => void }

export function DuetStage({ pets, occupied, reduced, close, initial = 0, player, notices }: Cast) {
  const modal = useRef<HTMLDialogElement>(null)
  const [actors] = useState(() => pets.filter(p => !occupied.includes(p.id)).slice(0, 2).map(p => p.id))
  const [index, select] = useState(stories[initial] ? initial : 0)
  const [a, b] = actors.map(id => pets.find(p => p.id === id))
  const motion = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)'), [])
  const [quiet, setQuiet] = useState(!!motion?.matches)
  useLayoutEffect(() => {
    const node = modal.current!
    node.showModal()
    const change = () => setQuiet(!!motion?.matches)
    motion?.addEventListener('change', change)
    return () => { motion?.removeEventListener('change', change); node.close() }
  }, [motion])
  useEffect(() => {
    const hide = () => { if (document.hidden) close() }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [close])
  const available = a && b && a.id !== b.id && actors.every(id => !occupied.includes(id))
  const key = JSON.stringify([index, reduced || quiet, ...[a, b].map(p =>
    [p?.id, p?.generation, p?.revision, p?.appearance, p?.packId, p?.modelSettings?.mode])])
  return <dialog ref={modal} aria-labelledby="duet-title" className="editor codex duet-stage"
    onCancel={e => { e.preventDefault(); close() }}>
    <div className="editor-heading">
      <h2 id="duet-title">双宠小剧场</h2>
      <button type="button" aria-label="关闭小剧场" onClick={close}>×</button>
    </div>
    <div className="duet-choices">
      {[a, b].map((pet, side) => <span key={side}>精灵 {side + 1} · <bdi>{pet ? petLabel(pet, pets) : '已离场'}</bdi></span>)}
      <label>短剧
        <select value={index} onChange={e => select(Number(e.target.value))}>
          {stories.map(([title], i) => <option key={title} value={i}>{title}</option>)}
        </select>
      </label>
    </div>
    {player && <small aria-live="polite">桌面按勾选顺序演出，交接标记和场地仅在小屋呈现。
      {pets.map(p => <span key={p.id}><bdi>{petLabel(p, pets)}</bdi> · {notices?.[p.id]}　</span>)}</small>}
    {available ? <Production player={player} key={key} pair={[a, b]} story={stories[index]!} reduced={reduced || quiet} />
      : <p role="status">演出已停止。请回到动作演示重新选择两只空闲精灵。</p>}
  </dialog>
}

function Production({ pair, story, reduced, player }: { player?: DemoPlayer; pair: Pair; story: Story; reduced: boolean }) {
  const [calibrating, calibrate] = useState(false)
  const [result, set] = useState<Awaited<ReturnType<typeof casting>>>()
  // The stage key includes both identities, appearances, display modes and
  // story. Ordinary dashboard renders must not restart a production.
  const initial = useRef(pair)
  useEffect(() => {
    if (reduced) return
    const active = new AbortController()
    void casting(initial.current, story, active.signal, !!player).then(result => {
      if (!active.signal.aborted) set(result)
    })
    return () => active.abort()
  }, [story, reduced, player])
  if (!result && !reduced) return <p role="status">正在匹配动作…</p>
  const actors: Pair = result?.reverse ? [pair[1], pair[0]] : pair
  const exchange = story[1] === 'duet-give' && story[2] === 'duet-open'
  return <>
    <p className="duet-note">{result?.reverse && '已按素材交换站位。'}{reduced ? '减动模式，仅展示关键时刻的对话。' : !result?.plans
      ? '短剧需要两只都配有对应的二维精灵图。当前用通用姿势和对白排练。'
      : '已匹配专属动作。拖动进度检查交接帧。'}</p>
    {result?.calibration ? <button type="button" className="duet-calibrate" onClick={() => calibrate(true)}>单独校准交接接点</button>
      : exchange && !reduced && <p className="duet-note">缺少可定位的递出或接收接点，仅排练姿势与对白。</p>}
    {calibrating && result?.calibration ? <ScorePreview cast={actors} still={false} score={result.calibration}
      player={player} close={() => calibrate(false)} /> :
      <Show player={player} actors={actors} plans={result?.plans} story={story} reduced={reduced} />}
  </>
}

function initial(plan: Plan | undefined, side: number) {
  const candidate = plan?.candidates.findIndex(animatedStrip) ?? 0
  return { candidate, take: plan ? sheetTake(plan.candidates[candidate]!, side, plan.resolvedAction) : standardTake(1, side) }
}

function Show({ actors, plans, story, reduced, player }: {
  player?: DemoPlayer; actors: Pair; plans?: Plans; story: Story; reduced: boolean
}) {
  const [clock] = useState(() => new DuetClock())
  const [choices, setChoices] = useState(() => [initial(plans?.[0], 0), initial(plans?.[1], 1)])
  const [turn, advance] = useState(0)
  const [playing, play] = useState(false)
  const [duration, setDuration] = useState(3200)
  const [progress, seek] = useState(reduced ? 500 : 0)
  const [guides, align] = useState(false)
  useEffect(() => {
    if (!playing) void clock.seek(progress)
  }, [progress, clock, playing])
  useEffect(() => {
    if (!playing) return
    let live = true
    let timer: number
    const start = performance.now()
    let previous = 0
    async function tick() {
      const elapsed = Math.floor((performance.now() - start) * 1000 / duration)
      // Always present the pivot even if decoding was slow.
      const point = previous < 500 && elapsed >= 500 ? 500 : Math.min(1000, elapsed)
      await clock.seek(point)
      if (!live) return
      seek(point)
      previous = point
      if (point >= 1000) play(false)
      else timer = window.setTimeout(tick, 40)
    }
    void tick()
    return () => { live = false; window.clearTimeout(timer) }
  }, [clock, duration, playing])

  const frames: Roles = {}
  actors.forEach((pet, i) => {
    const speaking = i ? progress >= 500 : progress <= 500
    const { candidate, take } = choices[i]!
    const { first, key, last } = take
    frames[pet.id] = {
      action: plans ? story[i ? 2 : 1] : speaking ? 'happy' : 'listening',
      message: speaking ? story[i ? 4 : 3] : '', paused: !playing, substitute: !plans,
      time: plans ? { sent: Date.now(), durationMs: duration, offset: progress * duration / 1000, markers: [],
        index: candidate, paused: !playing, cut: { first, key, last } } : undefined,
    }
  })
  useDemoPlayback(player, !reduced && (playing || progress > 0 && progress < 1000) ? story[0] + '/' + turn : undefined, frames)

  const names = actors.map(p => petLabel(p, actors))
  return <>
    <div className="duet-set" data-setting={story[1]} data-guides={guides || undefined}>
      {actors.map((pet, i) => {
        const plan = plans?.[i]
        const { candidate, take } = choices[i]!
        const bubble = i ? progress >= 500 : progress <= 500
        return <div key={pet.id}>
          <span className={'duet-speech side-' + i}>{bubble ? (i ? story[4] : story[3]) : names[i]}</span>
          <div className="duet-actor" style={placement(take)} data-flip={take.mirror || undefined}>
            {plan && pet.packId ? <Animated pack={pet.packId} plan={plan} clock={clock} candidate={candidate} take={take} />
              : !reduced ? <Fairy target="duet" instanceId={pet.id} appearance={pet.appearance}
                packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
                pose={bubble ? 'happy' : 'listening'} size={172} />
                : <strong>{names[i]}</strong>}
          </div>
        </div>
      })}
      {guides && <i aria-hidden="true" className="duet-mark" />}
    </div>
    <div className="duet-labels">{actors.map((p, i) =>
      <span key={p.id}>{names[i]} · {duetName(i ? story[2] : story[1])}</span>)}</div>
    {!reduced && <>
      <div className="duet-controls">
        <button type="button" onClick={() => { advance(n => n + 1); seek(0); play(!playing) }}>{playing ? '结束演出' : progress ? '重新演出' : '开始演出'}</button>
        <input aria-label="短剧进度" type="range" min={0} max={1000} value={progress}
          onChange={e => { play(false); seek(Number(e.target.value)) }} />
        <button type="button" onClick={() => { play(false); seek(500) }}>看交接帧</button>
      </div>
      {plans && <details onToggle={e => align(e.currentTarget.open)}>
        <summary>调整两只精灵的动作与接点</summary>
        <p>原片帧号从 1 起算。将两只的关键帧调到交接时刻，再把各自的接触部位对准圆心。移到其他剧情或关闭小剧场后恢复默认。</p>
        <fieldset disabled={playing}>
          <label>演出时长
            <input type="range" min={1600} max={16000} step={200} value={duration}
              onChange={e => setDuration(Number(e.target.value))} />
            <output>{duration / 1000} 秒</output>
          </label>
          <div className="duet-parts">{choices.map(({ candidate, take }, i) =>
            <Part key={actors[i]!.id} plan={plans[i]!} name={names[i]!} candidate={candidate}
              position={progress} take={take} change={(next, index = candidate) => {
                setChoices(choices.map((old, side) => i === side ? { take: next, candidate: index } : old))
              }} side={i} seek={seek} />)}</div>
        </fieldset>
      </details>}
    </>}
    {story[1] === 'duet-photo' && <p className="duet-note">{player ? '合影仅同步摆拍姿势' : '合影只在小剧场内摆拍'}，使用预设背景，不读取桌面或摄像头。</p>}
  </>
}

function Animated({ pack, plan, candidate, clock, take }: {
  pack: string; plan: Plan; candidate: number; clock: DuetClock; take: Take
}) {
  const { first, key, last } = take
  const track = useMemo(() => ({ cut: { first, key, last }, clock }), [first, key, last, clock])
  const flat = useMemo(() => ({ packId: pack, mode: '2d' as const }), [pack])
  const [notice, report] = useState('')
  return <>
    <WardrobeFrame packId={pack} plan={plan} action={plan.resolvedAction} candidate={candidate}
      size={172} track={track} modelSettings={flat} onNotice={report} />
    {notice && <small>{notice}</small>}
  </>
}

function Part({ plan, name, candidate, position, take, side, change, seek }: {
  plan: Plan; name: string; candidate: number; position: number; take: Take; side: number
  change: (take: Take, candidate?: number) => void; seek: (point: number) => void
}) {
  const item = plan.candidates[candidate]!
  const { first, last } = stripRange(item)
  const control = (label: string, field: 'first' | 'key' | 'last' | 'x' | 'y', min: number, max: number,
    time?: number, offset = time === undefined ? 0 : 1) => <label>{label}
      <input type="range" min={min + offset} max={max + offset} value={take[field] + offset} aria-label={name + label}
        onChange={e => {
          change({ ...take, [field]: Number(e.target.value) - offset })
          if (time !== undefined) seek(time)
        }} />
      <output>{time === undefined ? take[field] + '%' : take[field] + 1}</output>
    </label>
  return <div>
    <strong>{name} · 第 {frameAt(take, position) + 1} / {item.frameCount} 帧</strong>
    {plan.candidates.length > 1 && <label>候选
      <select value={candidate} onChange={e => {
        const next = Number(e.target.value)
        change(sheetTake(plan.candidates[next]!, side, plan.resolvedAction), next)
      }}>
        {plan.candidates.map((c, i) => animatedStrip(c) && <option key={i} value={i}>{i + 1} · {c.frameCount} 帧</option>)}
      </select>
    </label>}
    {control('入场', 'first', first, take.key, 0)}
    {control('关键帧', 'key', take.first, take.last, 500)}
    {control('收尾', 'last', take.key, last, 1000)}
    {control('接点 X', 'x', 0, 100)}
    {control('接点 Y', 'y', 0, 100)}
    <label>左右镜像<input type="checkbox" checked={take.mirror}
      onChange={e => change({ ...take, mirror: e.target.checked })} /></label>
  </div>
}
