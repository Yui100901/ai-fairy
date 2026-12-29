import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { PetId } from '../preview/model'
import { petLabel, type Profile } from '../profiles/model'
import { paperChannel, type Cue } from './paperCue'
import './play.css'

const duration = { throw: 320, fly: 680, catch: 520, return: 680, home: 700, drop: 860 }
type Stage = keyof typeof duration
const nextStage: Partial<Record<Stage, Stage>> = {
  throw: 'fly', fly: 'catch', catch: 'return', return: 'home',
}
type Pair = [PetId, PetId]
type Round = { id: string; stage: Stage; pair: string; open: PetId[]; participants: Pair }
type Event = { type: 'start'; round: Round } | { type: 'tick' | 'drop' | 'stop'; id: string }

export function playStep(round: Round | null, event: Event): Round | null {
  if (event.type === 'start') return round ?? event.round
  if (!round || round.id !== event.id) return round
  if (event.type === 'stop') return null
  if (event.type === 'drop') return round.stage === 'drop' ? round : { ...round, stage: 'drop' }
  const stage = nextStage[round.stage]
  return stage ? { ...round, stage } : null
}

// The room can have two or three columns or stack vertically. Measure the
// two participants, so the throw still lands on the receiver after a resize.
function PaperBall({ phase, participants }: { phase: Stage; participants: Pair }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const ball = ref.current
    const room = ball?.parentElement
    if (!room || !ball) return
    const cards = Array.from(room.querySelectorAll<HTMLElement>(':scope > .card'))
    const [from, to] = participants.map(id => cards.find(c => c.dataset.petId === id)?.querySelector('.touch'))
    if (!from || !to) return
    const position = () => {
      const bounds = room.getBoundingClientRect()
      const start = from.getBoundingClientRect()
      const end = to.getBoundingClientRect()
      if (!start.width || !end.width) return
      const horizontal = Math.abs(end.left - start.left) > Math.abs(end.top - start.top)
      const anchor = (name: string, box: DOMRect, side: number) => {
        const dx = horizontal ? side * 0.2 : 0.2
        ball.style.setProperty('--' + name + '-x', box.left - bounds.left + box.width * (0.5 + dx) + 'px')
        ball.style.setProperty('--' + name + '-y', box.top - bounds.top + box.height * 0.6 + 'px')
      }
      anchor('from', start, 1)
      anchor('to', end, -1)
    }
    position()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
    observer?.observe(room)
    observer?.observe(from)
    observer?.observe(to)
    window.addEventListener('resize', position)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [participants])
  return <span ref={ref} className={'paper-ball ' + phase} aria-hidden="true" />
}

export function usePaper(pets: Profile[], open: PetId[], busy: boolean, desktop: boolean, occupied: PetId[] = [], active = true) {
  const [round, dispatch] = useReducer(playStep, null)
  const serial = useRef(0)
  const live = useRef(round)
  useLayoutEffect(() => { live.current = round }, [round])
  const channel = useRef<BroadcastChannel | undefined>(undefined)
  const [chosen, choose] = useState<Pair>()
  const ids = pets.map(p => p.id)
  const participants: Pair = chosen?.every(id => ids.includes(id)) ? chosen : [ids[0] ?? '', ids[1] ?? '']
  const pair = JSON.stringify([ids, participants, pets.filter(p => participants.includes(p.id))
    .map(p => [p.id, p.generation, p.appearance, p.packId])])
  const ready = active && !busy && pets.length >= 2 && participants.every(id => !occupied.includes(id))
  const lost = !ready || (round && (round.pair !== pair || round.open.some(id => !open.includes(id))))

  useEffect(() => {
    if (!desktop) return
    const bus = paperChannel()
    if (!bus) return
    channel.current = bus
    bus.onmessage = ({ data }) => {
      if (data?.cue === 'busy') dispatch({ type: 'drop', id: data.round })
    }
    return () => {
      const previous = live.current
      if (previous && previous.stage !== 'drop') {
        for (const pet of previous.open) bus.postMessage({ round: previous.id, pet, cue: 'clear' })
      }
      channel.current = undefined
      bus.close()
    }
  }, [desktop])

  useEffect(() => {
    if (!round) return
    const { id, stage } = round
    if (!active) return dispatch({ type: 'stop', id })
    const drop = () => dispatch({ type: 'drop', id })
    if (stage !== 'drop' && (lost || document.hidden)) {
      drop()
      return
    }
    const notify = (pet: PetId, cue: Cue) => {
      if (round.open.includes(pet)) channel.current?.postMessage({ round: id, pet, cue })
    }
    const [first, second] = round.participants
    switch (stage) {
      case 'throw':
        notify(first, 'check')
        notify(second, 'check')
        notify(first, 'throw')
        break
      case 'catch': notify(second, 'catch'); break
      case 'return': notify(second, 'throw'); break
      case 'home': notify(first, 'catch'); break
      case 'drop':
        notify(first, 'clear')
        notify(second, 'clear')
        break
    }
    const timeout = window.setTimeout(() => dispatch({ type: 'tick', id }), duration[stage])
    if (stage !== 'drop') document.addEventListener('visibilitychange', drop)
    return () => {
      if (stage === 'home') {
        notify(first, 'clear')
        notify(second, 'clear')
      }
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', drop)
    }
  }, [round, lost, active])

  function start() {
    if (!ready || round || document.hidden) return
    dispatch({ type: 'start', round: {
      id: Date.now() + '-' + ++serial.current, stage: 'throw', open: open.filter(id => participants.includes(id)), pair, participants,
    } })
  }

  const phase = round?.stage
  const message = phase === 'drop' ? '纸团落地啦' : phase === 'home' ? '来回一轮！'
    : round ? '取消传球' : '传纸团'
  const cue = (id: PetId) => !round?.participants.includes(id) || lost ? '' : round.participants[0] === id
    ? phase === 'throw' ? '接住！' : phase === 'home' ? '接到啦！' : ''
    : phase === 'catch' ? '接到啦！' : phase === 'return' ? '还给你！' : ''
  const playing = !!round && phase !== 'drop' && phase !== 'home'
  const button = <>
    {pets.length > 2 && <span className="paper-pair">
      {participants.map((id, index) => {
        const other = participants[index ? 0 : 1]
        return <select key={index} title={index ? '接纸团' : '扔纸团'} aria-label={index ? '接纸团' : '扔纸团'} value={id} disabled={!!round}
          onChange={e => choose(index ? [other, e.target.value] : [e.target.value, other])}>
          {pets.map(p => <option key={p.id} value={p.id} disabled={other === p.id}>{petLabel(p, pets)}</option>)}
        </select>
      })}
    </span>}
    <button className="paper-control" aria-live="polite"
    title={!ready && !round ? '等两只精灵都空闲时再玩' : '在小屋里来回传一次纸团'}
    disabled={round ? !playing : !ready}
    onClick={() => round ? dispatch({ type: 'drop', id: round.id }) : start()}>
    <i aria-hidden="true" />{message}
  </button></>
  const ball = playing && !lost && phase && round && <PaperBall phase={phase} participants={round.participants} />
  return { button, ball, cue }
}
