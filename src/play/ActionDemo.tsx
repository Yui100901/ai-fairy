import { useEffect, useLayoutEffect, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { actionNames, type Action } from '../appearance/actions'
import { actionName, feedback, shortcutIds, type Shortcut } from '../pet/Play'
import { describe, type Reaction } from '../pet/reactions'
import type { CardPreview } from '../preview/usePreview'
import { petLabel, type Profile } from '../profiles/model'
import { actionPose, type Cue } from '../studio/scenes'
import { WorkDemo, type useWork } from '../work/WorkPanel'
import { useStill } from './Playroom'
import type { usePaper } from './Paper'
import { mailScore, starMail, type Score } from './score'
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

export function useDemoLink(cast: Profile[], enabled: boolean, desktop: boolean) {
  const [hidden, hide] = useState(document.hidden)
  const [consent, grant] = useState<string>()
  const identity = JSON.stringify(cast.map(p => [p.id, p.generation, p.packId, p.appearance, p.modelSettings]))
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
  return { hidden, active, identity, mayLink, change: (yes: boolean) => grant(yes && mayLink ? identity : undefined) }
}

interface Props {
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
  open(action: 'sling' | 'gather' | 'duet'): void
  link: ReturnType<typeof useDemoLink>
  work: ReturnType<typeof useWork>['demo']
}

type Take = { action: string; message: string; toy?: Shortcut; ms?: number; partner?: Reaction }
const poses = Object.entries(actionNames).filter(([key]) => key !== 'touched' && key !== 'sleep')

export function ActionDemo({ pets, selection, previews, paper, cues, effects, onHead,
  disabled, unavailable, reduced, preview, open, link, work }: Props) {
  const { cast, toggle } = selection
  const [take, perform] = useState<Take>()
  const [score, stage] = useState<Score>()
  const [turn, advance] = useState(0)
  const [pose, select] = useState<Action>('happy')
  const still = useStill(reduced)
  const count = cast.length
  const asleep = cast.some(p => previews[p.id]!.state.sleeping)
  const low = count > 0 && cast.every(p => previews[p.id]!.state.remaining <= 10)
  const locked = disabled || !count
  const playing = !!paper.ball
  const ready = !locked && !playing && !unavailable && !take
  useLayoutEffect(() => { perform(undefined); stage(undefined) }, [link.identity, link.active, disabled, playing])
  useLayoutEffect(() => { if (unavailable) stage(undefined) }, [unavailable])
  useEffect(() => {
    if (!take) return
    const stop = () => perform(undefined)
    const timer = window.setTimeout(stop, take.ms ?? 2600)
    document.addEventListener('visibilitychange', stop)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', stop)
    }
  }, [take])

  function run(next: Take) {
    perform(next)
    advance(n => n + 1)
  }
  function basic(id: Shortcut) {
    perform(undefined)
    if (id === 'sleep' || id === 'head') {
      for (const pet of cast) {
        const { state, send } = previews[pet.id]!
        if (id === 'head') {
          send({ type: 'pet' })
          if (!state.sleeping) onHead(pet.id)
        } else if (state.sleeping === asleep) send({ type: 'nap' })
      }
    } else run({ ...feedback[id], toy: id })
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
      <strong>{link.active ? '桌面联动中' : '静音预演'}</strong>
      {!preview && <label><input type="checkbox" checked={link.active} disabled={!link.mayLink || playing}
        aria-describedby="demo-impact" onChange={event => link.change(event.target.checked)} />联动桌面</label>}
      <small id="demo-impact">{preview || !count ? '仅在小屋中试演，退出后清空临时状态。' :
        <>勾选后，<bdi>{cast.map(p => petLabel(p, pets)).join('、')}</bdi> 的摸头可触发语音，打盹影响小屋卡片，传纸团与工作模拟会通知已召唤的小窗。换人、隐藏或离开本页即取消授权。</>}</small>
    </div>
    {count > 0 && <div className="room demo-stage" data-count={count} data-still={still || undefined}>
      {cast.map(pet => {
        const label = petLabel(pet, pets)
        const { state, pose, message } = previews[pet.id]!
        const muted = !pet.alerts && (state.reaction === 'low' || state.reaction === 'restored')
        const effect = effects[pet.id]
        const pass = paper.cue(pet.id)
        const role = take?.partner && pet === cast[1] ? describe(take.partner) : take
        const cue = pass ? { action: 'playing', message: pass } : role ?? cues[pet.id] ??
          (!state.sleeping && !state.reaction && effect ? describe(effect) : undefined)
        const action = cue?.action ?? (muted ? 'idle' : state.reaction === 'pet' ? 'touched' : state.reaction)
        return <article className={'card ' + pet.appearance} key={pet.id} data-pet-id={pet.id} aria-label={label}>
          <div className="meadow">
            <div className="identity"><strong>{label}</strong>{!link.active && <small>{state.remaining}%</small>}</div>
            <div className="touch">
              <Fairy target="home" instanceId={pet.id} revision={pet.generation}
                packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} appearance={pet.appearance}
                pose={action ? actionPose(action) : pose} action={action} still={still} size={152} />
              {!still && take?.toy && <i key={turn} className={'fairy-toy fairy-' + take.toy} aria-hidden="true" />}
            </div>
            <div role="status" className="bubble" data-line={cue && true} title={cue?.message}>{cue?.message ?? (muted ? '' : message)}</div>
          </div>
        </article>
      })}
      {paper.ball}
    </div>}
    <div className="demo-controls">
      <div className="demo-row" role="group" aria-label="基础动作">
        {shortcutIds.map(id => <button key={id} type="button"
          disabled={locked || (playing && id !== 'sleep') || (asleep && id !== 'sleep' && id !== 'head')}
          onClick={() => basic(id)}>{id === 'sleep' && asleep ? '叫醒' : actionName(id)}</button>)}
        {!link.active && <button type="button" disabled={locked || playing} onClick={() => {
          perform(undefined)
          for (const pet of cast) previews[pet.id]!.send({ type: 'sample', remaining: low ? 85 : 8 })
        }}>{low ? '恢复额度' : '模拟低额'}</button>}
      </div>
      <div className="demo-row">
        <select aria-label="标准动作" value={pose} onChange={event => select(event.target.value as Action)}>
          {poses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <button className="demo-primary" type="button" disabled={locked || playing || asleep}
          onClick={() => run({ action: pose, message: actionNames[pose] })}>{count > 1 ? '同步演示' : '开始演示'}</button>
        {take && <button type="button" onClick={() => perform(undefined)}>停止演示</button>}
      </div>
      <div className="demo-row demo-scenes" role="group" aria-label="互动动作">
        <button type="button" aria-haspopup="dialog" disabled={!ready || count !== 1} onClick={() => open('sling')}>抛纸团</button>
        <fieldset className="demo-pass" disabled={!!take || (unavailable && !playing)}>{paper.button}</fieldset>
        <button type="button" aria-haspopup="dialog" disabled={!ready || count !== 2} onClick={() => open('duet')}>双宠小剧场</button>
        <button type="button" disabled={!ready || count !== 2}
          onClick={() => run({ ...describe({ action: 'work-done' }), partner: { action: 'buddy-cheer' } })}>击掌</button>
        <button type="button" disabled={!ready || count !== 2}
          onClick={() => run({ ...describe({ action: 'work-failed' }), partner: { action: 'buddy-comfort' } })}>安慰</button>
        <button type="button" aria-haspopup="dialog" disabled={!ready || count < 2} onClick={() => open('gather')}>叫大家过来</button>
      </div>
      <div className="demo-row" role="group" aria-label="星邮局">
        <strong>星邮局</strong>
        {starMail.composites.filter(action => action.slots === count).map(action =>
          <button key={action.id} type="button" aria-haspopup="dialog" disabled={!ready}
            onClick={() => stage(mailScore(action, cast.map(pet => !!pet.packId)))}>{action.name}</button>)}
      </div>
      {score && score.actions.length === count &&
        <ScorePreview cast={cast} score={score} still={still} close={() => stage(undefined)} />}
      <p>{disabled ? '请等待当前操作结束，或检查勿扰和互动暂停设置。'
        : !count ? '先选择一至三只出场精灵。' : asleep ? '先叫醒打盹的精灵，再一起玩。'
        : unavailable || take ? '等选中的精灵都空闲后，就能开始互动。'
        : '选一只抛纸团，两只传纸团或演短剧，两到三只可以聚会。'}</p>
      <WorkDemo pets={cast} demo={work} disabled={locked || playing || asleep}
        rehearse={link.active ? undefined : phase => run(describe({ action: `work-${phase}` }))} />
    </div>
  </div>
}
