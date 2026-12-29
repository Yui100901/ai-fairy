import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Fairy } from '../appearance/Fairy'
import { actionNames, type Action } from '../appearance/actions'
import { actionName, feedback, shortcutIds, type Shortcut } from '../pet/Play'
import { describe, type Reaction } from '../pet/reactions'
import type { CardPreview } from '../preview/usePreview'
import { petLabel, type Profile } from '../profiles/model'
import { actionPose, type Cue } from '../studio/scenes'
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
  children: ReactNode
}

type Take = { action: string; message: string; toy?: Shortcut; ms?: number; partner?: Reaction }
const poses = Object.entries(actionNames).filter(([key]) => key !== 'touched' && key !== 'sleep')

export function ActionDemo({ pets, selection, previews, paper, cues, effects, onHead,
  disabled, unavailable, reduced, preview, open, children }: Props) {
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
  const identity = JSON.stringify(cast.map(p => [p.id, p.generation, p.packId, p.appearance]))
  useLayoutEffect(() => { perform(undefined); stage(undefined) }, [identity, disabled, playing])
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
            <div className="identity"><strong>{label}</strong>{preview && <small>{state.remaining}%</small>}</div>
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
        {preview && <button type="button" disabled={locked || playing} onClick={() => {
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
      {children}
    </div>
  </div>
}
