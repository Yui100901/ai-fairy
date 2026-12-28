import { useEffect, useReducer, useRef } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import { paperChannel, type Cue } from './paperCue'
import './play.css'

const duration = { throw: 320, fly: 680, catch: 520, return: 680, home: 700, drop: 860 }
type Stage = keyof typeof duration
const nextStage: Partial<Record<Stage, Stage>> = {
  throw: 'fly', fly: 'catch', catch: 'return', return: 'home',
}
type Round = { id: string; stage: Stage; pair: string; open: PetId[] }
type Event = { type: 'start'; round: Round } | { type: 'tick' | 'drop'; id: string }

export function playStep(round: Round | null, event: Event): Round | null {
  if (event.type === 'start') return round ?? event.round
  if (!round || round.id !== event.id) return round
  if (event.type === 'drop') return round.stage === 'drop' ? round : { ...round, stage: 'drop' }
  const stage = nextStage[round.stage]
  return stage ? { ...round, stage } : null
}

export function usePaper(pets: Profile[], open: PetId[], busy: boolean, desktop: boolean) {
  const [round, dispatch] = useReducer(playStep, null)
  const serial = useRef(0)
  const channel = useRef<BroadcastChannel | undefined>(undefined)
  const pair = JSON.stringify(pets.map(p => [p.id, p.generation, p.appearance, p.packId]))
  const ready = !busy && pets.length === 2
  const lost = !ready || (round && (round.pair !== pair || round.open.some(id => !open.includes(id))))

  useEffect(() => {
    if (!desktop) return
    const bus = paperChannel()
    if (!bus) return
    channel.current = bus
    bus.onmessage = ({ data }) => {
      if (data?.cue === 'busy') dispatch({ type: 'drop', id: data.round })
    }
    return () => { channel.current = undefined; bus.close() }
  }, [desktop])

  useEffect(() => {
    if (!round) return
    const { id, stage } = round
    const drop = () => dispatch({ type: 'drop', id })
    if (stage !== 'drop' && (lost || document.hidden)) {
      drop()
      return
    }
    const notify = (pet: PetId, cue: Cue) => channel.current?.postMessage({ round: id, pet, cue })
    switch (stage) {
      case 'throw':
        notify('antigravity', 'check')
        notify('codex', 'throw')
        break
      case 'catch': notify('antigravity', 'catch'); break
      case 'return': notify('antigravity', 'throw'); break
      case 'home': notify('codex', 'catch'); break
      case 'drop':
        notify('codex', 'clear')
        notify('antigravity', 'clear')
        break
    }
    const timeout = window.setTimeout(() => dispatch({ type: 'tick', id }), duration[stage])
    if (stage !== 'drop') document.addEventListener('visibilitychange', drop)
    return () => {
      if (stage === 'home') {
        notify('codex', 'clear')
        notify('antigravity', 'clear')
      }
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', drop)
    }
  }, [round, lost])

  function start() {
    if (!ready || round || document.hidden) return
    dispatch({ type: 'start', round: {
      id: Date.now() + '-' + ++serial.current, stage: 'throw', open, pair,
    } })
  }

  const phase = round?.stage
  const message = phase === 'drop' ? '纸团落地啦' : phase === 'home' ? '来回一轮！'
    : round ? '取消传球' : '传纸团'
  const cue = (index: number) => index === 0
    ? phase === 'throw' ? '接住！' : phase === 'home' ? '接到啦！' : ''
    : phase === 'catch' ? '接到啦！' : phase === 'return' ? '还给你！' : ''
  const playing = !!round && phase !== 'drop' && phase !== 'home'
  const button = <button className="paper-control" aria-live="polite"
    title={!ready && !round ? '等两只精灵都空闲时再玩' : '在小屋里来回传一次纸团'}
    disabled={round ? !playing : !ready}
    onClick={() => round ? dispatch({ type: 'drop', id: round.id }) : start()}>
    <i aria-hidden="true" />{message}
  </button>
  const ball = playing && <span className={'paper-ball ' + phase} aria-hidden="true" />
  return { button, ball, cue }
}
