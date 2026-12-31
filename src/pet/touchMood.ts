import { useLayoutEffect, useRef, useState } from 'react'
import { touchSettings, type TouchContext, type TouchMind } from './touchPsychology'
import type { Preferences } from '../social/model'

export const moods = {
  curious: '嗯？怎么啦？', weary: '又来啦…', upset: '有点委屈了…', angry: '要炸毛啦！',
  clingy: '快抱抱我！', soothed: '放心啦。'
}
export type Mood = keyof typeof moods
type Touch = 'poke' | 'comfort'
interface Round {
  round: number
  count: number
  quick: number
  last: number
  expires: number
  comfort: number
  mood?: Mood
  locked?: boolean
  shortened?: boolean
}

// Only the last timestamp is needed for cadence. A rapid run and the longer
// emotional memory have independent cutoffs. No state survives this opening.
export function touchMemory(random = Math.random) {
  let current: Round | undefined
  let serial = 0
  function feed(now: number, touch: Touch, temperament: Preferences['temperament'] = 'calm', mind?: TouchMind) {
    if (current && (now >= current.expires || now < current.last)) current = undefined
    if (touch === 'comfort') {
      if (!current?.mood) { current = undefined; return }
      const remaining = current.expires - now
      const required = mind ? touchSettings(mind,current.quick).comfort : 2
      if (!required) return {...current}
      if (++current.comfort >= required || remaining <= 1500) {
        const result = { ...current, mood: 'soothed' as const, count: 0, expires: now + 800 }
        current = undefined
        return result
      }
      current.expires = now + Math.min(remaining * .5, 8000)
      if (mind) current.shortened = true
      return { ...current }
    }
    const r: Round = current ??= { round: ++serial, count: 0, quick: 0, last: now, expires: now, comfort: 0 }
    r.quick = now - r.last <= 650 ? r.quick + 1 : 1
    r.last = now
    r.comfort = 0
    r.count++
    if (mind) {
      if (r.locked) return {...r}
      const {patience,anger,cling,calmMs} = touchSettings(mind,r.quick)
      if (!patience || !calmMs) { current = undefined; return }
      const curious = Math.ceil(3*patience/13), weary = Math.ceil(6*patience/13)
      const deadline = now + (r.count < curious ? 5000 : r.count < patience ? 20000 : calmMs)
      r.expires = r.shortened ? Math.min(r.expires,deadline) : deadline
      if (r.count >= patience) {
        const draw = random()
        r.locked = true
        r.mood = draw < anger ? 'angry' : draw < 1-(1-anger)*cling ? 'upset' : 'clingy'
      } else if (r.count >= weary) r.mood = 'weary'
      else if (r.count >= curious && !r.mood) r.mood = 'curious'
      return {...r}
    }
    if (r.count <= 13) r.expires = now + (r.count < 3 ? 5000 : r.count < 13 ? 20000 : 60000)
    if (r.count === 3) r.mood = 'curious'
    if (r.count === 6) r.mood = 'weary'
    if (r.count === 13) {
      const roll = random()
      const favorite = { calm: 'upset', shy: 'upset', playful: 'clingy', brave: 'angry' } as const
      r.mood = roll < .6 ? favorite[temperament] : roll < .8 ? 'clingy' : 'angry'
    }
    return { ...r }
  }
  return { feed, clear: () => { current = undefined } }
}

export function useTouchMood(identity: string, enabled: boolean, busy: boolean,
  temperament: Preferences['temperament'] | undefined, emit: (stage: Mood, round: number, hotspot?: string) => void,
  context?: TouchContext) {
  const [memory] = useState(() => touchMemory())
  const [state, set] = useState<Round>()
  const [feedback, show] = useState<Mood>()
  const pending = useRef<number>(undefined)
  const live = useRef({ busy, emit, temperament, context })
  const previous = useRef<Round>(undefined)
  const timer = useRef<number>(undefined)
  function cancel() { window.clearTimeout(pending.current); pending.current = undefined }
  useLayoutEffect(() => {
    live.current = { busy, emit, temperament, context }
    if (busy) { cancel(); show(undefined) }
  })
  useLayoutEffect(() => {
    set(undefined)
    show(undefined)
    previous.current = undefined
    return () => { cancel(); window.clearTimeout(timer.current); memory.clear() }
  }, [enabled, identity, memory])
  useLayoutEffect(() => {
    if (!state) return
    const id = window.setTimeout(() => { set(undefined); show(undefined) }, Math.max(0, state.expires - performance.now()))
    return () => window.clearTimeout(id)
  }, [state])
  function feed(touch: Touch, hotspot?: string, silent = false) {
    if (!enabled || live.current.busy || document.hidden) return
    const {context,temperament} = live.current
    const next = memory.feed(performance.now(), touch, temperament, context?.mind)
    context?.confirm(touch,next?.round,next?.quick ?? 1)
    const prior = previous.current
    previous.current = next
    set(next)
    if (!next?.mood) return false
    if (prior?.round === next.round && prior.mood === next.mood) return true
    window.clearTimeout(timer.current)
    show(next.mood)
    timer.current = window.setTimeout(() => show(undefined), 1200)
    if (!silent) live.current.emit(next.mood, next.round, hotspot)
    return true
  }
  function body(detail: number, ordinary: () => void) {
    cancel()
    // The browser assigns 2 to the second click of a chat gesture.
    if (detail === 1) pending.current = window.setTimeout(() => {
      if (!document.hidden && !live.current.busy && !feed('poke')) ordinary()
    }, 500)
  }
  return { enabled, state: enabled && !busy ? state : undefined, feedback: enabled && !busy ? feedback : undefined,
    body, feed, cancel }
}
