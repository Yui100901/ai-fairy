import { readMapping, selectCue } from '../work/visual'
import type { Phase, Detail } from '../work/model'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { interactionId } from '../appearance/interactions'
import { useInteractionReceipt } from '../pet/interactionReceipt'
import { usePeekOffset } from '../pet/interactionPhase'
import { Fairy } from '../appearance/Fairy'
import { actionNames, type Action } from '../appearance/actions'
import { feedback, type Shortcut } from '../pet/Play'
import { describe, type Reaction } from '../pet/reactions'
import type { CardPreview } from '../preview/usePreview'
import { petLabel, type Profile } from '../profiles/model'
import { actionPose, type Cue } from '../studio/scenes'
import { WorkDemo, type useWork } from '../work/WorkPanel'
import { useStill } from './Playroom'
import { demoRoll, useDesktopSession, useDemoPlayback, type Roles } from './desktopDemo'
import type { usePaper } from './Paper'
import { fits, mail, registered, type DemoEntry } from './demoCatalog'
import { DemoLibrary, useDemoDirectory } from './DemoLibrary'
import { legacyKeys, mailScore, type Score } from './score'
import { relayScore, relayLabels, type Response } from '../social/relay'
import { TossPreview } from './TossPreview'
import { ScorePreview } from './ScorePreview'
import './demo.css'

const limit = 3

// Resolve identities in casting order, not roster order. Only the first visit
// may pick a default. A removed participant must never silently be replaced.
export function useDemoCast(pets: Profile[], active: boolean) {
  const [ids, choose] = useState<string[]>()
  const cast = ids === undefined ? pets.slice(0, 1)
    : ids.flatMap(id => pets.find(p => p.id === id) ?? [])
  useEffect(() => {
    if ((active && !ids && cast.length) || (ids && ids.length !== cast.length)) choose(cast.map(p => p.id))
  }, [active, cast, ids])
  function toggle(pet: Profile) {
    if (cast.includes(pet)) choose(cast.filter(p => p !== pet).map(p => p.id))
    else if (cast.length < limit) choose([...cast, pet].map(p => p.id))
  }
  return { cast, toggle }
}

export function useDemoLink(cast: Profile[], enabled: boolean, desktop: boolean, opened: string[], paused: string[]) {
  const [hidden, hide] = useState(document.hidden)
  const [consent, grant] = useState<string>()
  const identity = JSON.stringify(cast.map(p => [p.id, p.generation, p.revision, p.packId, p.appearance, p.modelSettings]))
  useLayoutEffect(() => {
    const visibility = () => {
      if (document.hidden) grant(undefined)
      hide(document.hidden)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])
  const mayLink = desktop && enabled && !hidden && !!cast.length
  const active = mayLink && consent === identity
  useLayoutEffect(() => { if (!active) grant(undefined) }, [active, identity])
  const session = useDesktopSession(cast, opened, active)
  return { ...session, paused, hidden, active, identity, mayLink, change: (yes: boolean) => grant(yes && mayLink ? identity : undefined) }
}

interface Props {
  preferences?: import('../social/model').Config['pets']
  pets: Profile[]
  selection: ReturnType<typeof useDemoCast>
  previews: Record<string, CardPreview>
  paper: ReturnType<typeof usePaper>
  cues: Partial<Record<string, Cue>>
  effects: Partial<Record<string, Reaction>>
  onHead(id: string): void
  disabled: boolean
  unavailable: boolean
  reduced?: boolean
  preview: boolean
  open(action: 'sling' | 'gather' | 'duet', story?: number): void
  link: ReturnType<typeof useDemoLink>
  work: ReturnType<typeof useWork>['demo']
}

type Side = 'left' | 'right'
function DemoTouch({ children, peek, request }: { children: ReactNode; peek?: Side; request?: string }) {
  const root = useRef<HTMLDivElement>(null)
  usePeekOffset(root, peek)
  const receipt = useInteractionReceipt(root, 'edge', request)
  return <>
    <div className="touch" ref={root} data-peek-demo={peek}>{children}</div>
    {request && receipt && <small className="demo-result">{receipt}</small>}
  </>
}

const edgePreview = [
  { action: 'idle', message: '贴边驻留，显示全身' },
  { action: 'idle', stage: 'edge-hide', message: '移开，缩回边缘' },
  { action: 'idle', stage: 'edge-peek', message: '保持露头，缺少头部安全区时完整贴边' },
  { action: 'duet-wave', stage: 'edge-show', message: '靠近，向屏内探出' },
  { action: 'moving', message: '退出并恢复自由位置' },
]
type Take = { edge?: boolean; action: string; message: string; toy?: Shortcut; ms?: number; partner?: Reaction; work?: { phase: Phase; count: number; detail?: Detail } }

export function ActionDemo({ preferences, pets, selection, previews, paper, cues, effects, onHead,
  disabled, unavailable, reduced, preview, open, link, work }: Props) {
  const { cast, toggle } = selection
  const [touch, gesture] = useState<'head' | 'sleep'>()
  const [simulation, simulate] = useState(0)
  const [take, perform] = useState<Take>()
  const [response, respond] = useState<Response>('catch')
  const [tossing, toss] = useState(false)
  const [phase, step] = useState(0)
  const [side, changeSide] = useState<Side>('right')
  const [score, stage] = useState<Score>()
  const [turn, advance] = useState(0)
  const [pose, select] = useState<Action>('happy')
  const directory = useDemoDirectory(link.identity)
  const poses = directory.snapshot.items.flatMap(item => {
    const key = legacyKeys.get(item.actionId)
    return item.sourceKind === 'builtin' && item.entries.includes('demo') && item.kind === 'atom' &&
      key && key !== 'touched' && key !== 'sleep' && Object.hasOwn(actionNames, key)
      ? [[key, item.name] as const] : []
  })
  const still = useStill(reduced)
  const count = cast.length
  const asleep = cast.some(p => previews[p.id]!.state.sleeping)
  const low = count > 0 && cast.every(p => previews[p.id]!.state.remaining <= 10)
  const locked = disabled || !count
  const playing = !!paper.ball || !!paper.session
  const ready = !locked && !playing && !unavailable && !take
  useLayoutEffect(() => { gesture(undefined); simulate(0); perform(undefined); stage(undefined); toss(false) }, [link.identity, link.active, disabled, playing])
  useLayoutEffect(() => { if (unavailable || directory.loading || directory.failed) stage(undefined) }, [unavailable, directory.loading, directory.failed])
  useLayoutEffect(() => { stage(undefined) }, [directory.snapshot.revision])
  useLayoutEffect(() => { if (score) { simulate(0); gesture(undefined) } }, [score])
  useEffect(() => {
    if (!take) return
    const stop = () => perform(undefined)
    const stages = take.edge ? edgePreview.map((_, index) =>
      window.setTimeout(() => step(index), index * 1050)) : []
    const timer = window.setTimeout(stop, take.ms ?? 2600)
    document.addEventListener('visibilitychange', stop)
    return () => {
      window.clearTimeout(timer)
      stages.forEach(id => window.clearTimeout(id))
      document.removeEventListener('visibilitychange', stop)
    }
  }, [take])

  const roles: Roles = {}
  const touched = touch === 'sleep' ? asleep : touch === 'head' && cast.some(p => previews[p.id]!.state.reaction === 'pet')
  const mirrored = take && !take.work && !take.edge ? take : undefined
  const roll = demoRoll(turn)
  const simulating = simulation && cast.every(p => work.targets[p.id] && effects[p.id])
  for (const { id } of cast) {
    const pass = paper.cue(id)
    if (pass) roles[id] = { action: 'playing', message: pass, beat: pass, still }
    else if (mirrored) {
      const role = mirrored.partner && id === cast[1]?.id ? describe(mirrored.partner) : mirrored
      roles[id] = { action: role.action, message: role.message, toy: mirrored.toy, still, roll }
    } else if (touched && touch) {
      const { action, message } = feedback[touch]
      roles[id] = { action, message, still, roll }
    } else if (simulating) {
      const { action, message } = describe(effects[id]!)
      roles[id] = { action, message, still }
    }
  }
  const session = score ? undefined : paper.session ?? (simulating ? 'work/' + simulation : mirrored || touched ? 'take/' + turn : undefined)
  useDemoPlayback(link.player, session, roles)

  function run(next: Take) {
    gesture(undefined)
    simulate(0)
    step(0)
    perform(next)
    advance(n => n + 1)
  }
  function basic(id: Shortcut) {
    perform(undefined)
    if (id === 'sleep' || id === 'head') {
      if (id === 'sleep') simulate(0)
      gesture(id === 'sleep' && asleep ? undefined : id)
      advance(n => n + 1)
      for (const pet of cast) {
        const { state, send } = previews[pet.id]!
        if (id === 'head') {
          send({ type: 'pet' })
          if (!state.sleeping) onHead(pet.id)
        } else if (state.sleeping === asleep) send({ type: 'nap' })
      }
    } else run({ ...feedback[id], toy: id })
  }

  function control(e: DemoEntry) {
    const c = e.controller
    if (!c) return null
    if (c.kind === 'work') return <WorkDemo onSimulation={() => { gesture(undefined); perform(undefined); simulate(n => n + 1) }} key={e.key} pets={cast} demo={work} disabled={locked || playing || asleep}
      rehearse={link.active ? undefined : (phase, count, detail) => run({ ...describe({ action: `work-${phase}` }), work: { phase, count, detail } })} />
    if (c.kind === 'toy') return <button key={e.key} type="button"
      disabled={locked || (playing && c.id !== 'sleep') || (asleep && c.id !== 'sleep' && c.id !== 'head')}
      onClick={() => basic(c.id)}>{c.id === 'sleep' && asleep ? '叫醒' : e.label}</button>
    if (c.kind === 'quota') return link.active ? null : <button key={e.key} type="button" disabled={locked || playing} onClick={() => {
      perform(undefined)
      for (const pet of cast) previews[pet.id]!.send({ type: 'sample', remaining: low ? 85 : 8 })
    }}>{low ? '恢复额度' : e.label}</button>
    if (c.kind === 'pass') return <fieldset key={e.key} className="demo-pass"
      disabled={!!take || (unavailable && !playing)}>{paper.button}</fieldset>
    const blocked = !ready || !fits(e, count)
    if (c.kind === 'relay') return <span key={e.key}>
      <select aria-label="伙伴接救预演" value={response} disabled={blocked} onChange={e => respond(e.target.value as Response)}>
        {Object.entries(relayLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="button" disabled={blocked} onClick={() => stage(relayScore(response))}>{e.label}</button>
    </span>
    if (c.kind === 'toss') return <button key={e.key} type="button" disabled={blocked}
      aria-expanded={tossing} onClick={() => toss(!tossing)}>{e.label}</button>
    if (c.kind === 'clap' || c.kind === 'comfort') return <button key={e.key} type="button" disabled={blocked}
      onClick={() => run(c.kind === 'clap'
        ? { ...describe({ action: 'work-done' }), partner: { action: 'buddy-cheer' } }
        : { ...describe({ action: 'work-failed' }), partner: { action: 'buddy-comfort' } })}>{e.label}</button>
    return <button key={e.key} type="button" aria-haspopup="dialog" disabled={blocked}
      onClick={() => {
        if (c.kind === 'duet') open('duet', c.story)
        else if (c.kind === 'gather' || c.kind === 'sling') open(c.kind)
      }}>{e.label}</button>
  }

  return <div className="action-demo">
    <div className="demo-heading">
      <h2>出场精灵</h2>
      <span>{count} / {limit} 只 · 按勾选顺序出场</span>
    </div>
    {!pets.length ? <p>先在「我的精灵」中启用精灵，再回来演示。</p> :
    <div className="demo-cast" role="group" aria-label="出场精灵">
      {pets.map(pet => {
        const order = cast.indexOf(pet)
        const label = petLabel(pet, pets)
        return <label key={pet.id} className={pet.appearance}>
          <input type="checkbox" aria-label={'选择' + label} checked={order !== -1}
            disabled={playing || (order === -1 && count >= limit)} onChange={() => toggle(pet)} />
          <bdi>{label}</bdi>{order >= 0 && <span aria-hidden="true">{order + 1}</span>}
        </label>
      })}
    </div>}
    <div className="demo-link" data-linked={link.active || undefined}>
      <strong>{link.active ? '已允许联动' : '静音预演'}</strong>
      {!preview && <label><input type="checkbox" checked={link.active} disabled={!link.mayLink || (playing && !link.active)}
        aria-describedby="demo-impact" onChange={event => link.change(event.target.checked)} />联动桌面</label>}
      <small id="demo-impact">{preview || !count ? '仅在小屋中试演，退出后清空临时状态。' :
        <>勾选后，<bdi>{cast.map(p => petLabel(p, pets)).join('、')}</bdi> 的摸头沿用已有语音授权，打盹影响小屋卡片。已召唤的小窗可同步标准动作、玩具、传纸团、单宠和多人节目和单独授权的工作模拟。换人、隐藏或离开本页即取消授权。</>}</small>
      {link.paused.length > 0 && <small>{cast.filter(p => link.paused.includes(p.id)).map(p => petLabel(p, pets)).join('、')} 已暂停，请先恢复互动。</small>}
      {link.active && <>
        <small>额度模拟、场地背景、飞行轨迹、贴边和移动窗口仅在小屋预演。联动不改变驻留、物理设置或网络权限。</small>
        <small aria-live="polite">{cast.map(p => <span key={p.id}><bdi>{petLabel(p, pets)}</bdi> · {link.notices[p.id]}　</span>)}</small>
        <button type="button" disabled={!!session} onClick={link.retry}>重新检查小窗</button>
        {!!simulating && <button type="button" onClick={() => simulate(0)}>停止桌面演示</button>}
      </>}
    </div>
    {count > 0 && <div className="room demo-stage" data-count={count} data-still={still || undefined}>
      {cast.map(pet => {
        const label = petLabel(pet, pets)
        const { state, pose, message } = previews[pet.id]!
        const muted = !pet.alerts && (state.reaction === 'low' || state.reaction === 'restored')
        const effect = !simulation && work.targets[pet.id] ? undefined : effects[pet.id]
        const pass = paper.cue(pet.id)
        const role = take?.edge ? edgePreview[phase] : take?.work ? describe({
          action: `work-${take.work.phase}`,
          workCue: selectCue(take.work.phase, take.work.count, take.work.detail, readMapping(pet.id)),
        }) : take?.partner && pet === cast[1] ? describe(take.partner) : take
        const cue = pass ? { action: 'playing', message: pass } : role ?? cues[pet.id] ??
          (!state.sleeping && !state.reaction && effect ? describe(effect) : undefined)
        const action = cue?.action ?? (muted ? 'idle' : state.reaction === 'pet' ? 'touched' : state.reaction)
        const stage = take?.edge && !still ? edgePreview[phase]?.stage : undefined
        const mapped = stage && interactionId(stage, side)
        return <article className={'card ' + pet.appearance} key={pet.id} data-pet-id={pet.id} aria-label={label}>
          <div className="meadow" data-edge-demo={take?.edge && !still && phase !== edgePreview.length - 1 ? side : undefined}>
            <div className="identity"><strong>{label}</strong>{!link.active && <small>{state.remaining}%</small>}</div>
            <DemoTouch request={mapped} peek={stage && stage !== 'edge-show' ? side : undefined}>
              <Fairy target="home" instanceId={pet.id} demoRoll={mirrored || touched ? roll : undefined} revision={pet.generation}
                packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} appearance={pet.appearance}
                pose={stage === 'edge-show' ? 'happy' : action ? actionPose(action) : pose} action={mapped ?? action}
                sourceId={mapped ? 'builtin' : undefined} still={still} size={152} />
              {!still && take?.toy && <i key={turn} className={'fairy-toy fairy-' + take.toy} aria-hidden="true" />}
            </DemoTouch>
            <div role="status" className="bubble" data-line={cue && true} title={cue?.message}>{cue?.message ?? (muted ? '' : message)}</div>
          </div>
        </article>
      })}
      {paper.ball}
    </div>}
    <div className="demo-controls">
      <DemoLibrary directory={directory} cast={cast} identity={link.identity} linked={link.active}
        ready={ready} control={control} stage={stage}>
        <div className="demo-row" role="group" aria-label="基础动作">
          {registered.filter(e => e.controller?.kind === 'toy' || e.controller?.kind === 'quota').map(control)}
        </div>
        <div className="demo-row">
          <select aria-label="标准动作" value={pose} onChange={event => select(event.target.value as Action)}>
            {poses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <button className="demo-primary" type="button" disabled={locked || playing || asleep || !poses.some(([id]) => id === pose)}
            onClick={() => run({ action: pose, message: actionNames[pose] })}>{count > 1 ? '同步演示' : '开始演示'}</button>
          <select aria-label="探头预演侧边" value={side} disabled={!ready} onChange={e => changeSide(e.target.value as Side)}>
            <option value="left">屏幕左侧</option><option value="right">屏幕右侧</option>
          </select>
          <button type="button" disabled={!ready || asleep}
            onClick={() => run({ ...edgePreview[0]!, edge: true, ms: edgePreview.length * 1050 })}>贴边与探头预演</button>
        </div>
        <div className="demo-row demo-scenes" role="group" aria-label="互动动作">
          {registered.filter(e => e.controller && !['toy', 'quota', 'work'].includes(e.controller.kind) &&
            (e.controller.kind !== 'duet' || e.controller.story === undefined)).map(control)}
        </div>
        <div className="demo-row" role="group" aria-label="星邮局">
          <strong>星邮局</strong>
          {mail.filter(e => fits(e, count)).map(e =>
            <button key={e.key} type="button" aria-haspopup="dialog" disabled={!ready}
              onClick={() => stage(mailScore(e.mail!, cast.map(pet => !!pet.packId)))}>{e.label}</button>)}
        </div>
        {registered.filter(e => e.controller?.kind === 'work').map(control)}
      </DemoLibrary>
      {tossing && count === 1 && ready && <TossPreview preferences={preferences?.[cast[0]!.id]} pet={cast[0]!} still={still} />}
      {take && <button type="button" className="demo-stop" onClick={() => perform(undefined)}>停止演示</button>}
      {score && score.actions.length === count &&
        <ScorePreview cast={score.order?.map(i => cast[i]!) ?? cast} score={score} still={still} player={link.player} notices={link.notices} close={() => stage(undefined)} />}
      <p>{disabled ? '请等待当前操作结束，或检查勿扰和互动暂停设置。'
        : !count ? '先选择一至三只出场精灵。' : asleep ? '先叫醒打盹的精灵，再一起玩。'
        : unavailable || take ? '等选中的精灵都空闲后，就能开始互动。'
        : '选一只抛纸团，两只传纸团或演短剧，两到三只可以聚会。'}</p>
    </div>
  </div>
}
