import { useCallback, useEffect, useRef, useState } from 'react'
import { feedback, type Activity } from './Play'

interface Play {
  kind: Activity
  turn: number
  automatic: boolean
  until: number
}

const idle: Play = { kind: 'idle', turn: 0, automatic: false, until: Infinity }
const toys = ['ball', 'snack', 'spin', 'jump', 'heart', 'bubble', 'star'] as const

// One expiry timer per window. Targeted actions on different free members can
// overlap. Omitting a target always applies to the whole window (e.g. drag).
export function useGroupActivity(count: number, free: boolean, interaction: string) {
  const [saved, setPlays] = useState<Play[]>(() => Array(count).fill(idle))
  const [identity, setIdentity] = useState(interaction)
  const plays = identity === interaction ? saved : Array<Play>(count).fill(idle)
  if (identity !== interaction) {
    setIdentity(interaction)
    setPlays(plays)
  }
  const turn = useRef(0)
  const play = useCallback((kind: Activity, target?: number, automatic = false) => {
    const until = Date.now() + (feedback[kind].ms ?? Infinity)
    const next = kind === 'idle' ? idle : { kind, turn: ++turn.current, until, automatic }
    setPlays(current => current.map((old, i) => {
      if (free && target !== undefined && i !== target) return old
      if (automatic && old.kind !== 'idle') return old
      return next
    }))
  }, [free])

  const expiry = Math.min(...plays.map(item => item.until))
  useEffect(() => {
    if (!Number.isFinite(expiry)) return
    const timer = window.setTimeout(() => {
      // Coarse system clocks can report a time just before our deadline.
      const now = Math.max(expiry, Date.now())
      setPlays(current => current.map(item => item.until <= now ? idle : item))
    }, Math.max(0, expiry - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiry])

  // Only deliberate interactions compete with paper, chat and quota cues.
  const latest = plays.reduce((best, item) => !item.automatic && item.turn > best.turn ? item : best, idle)
  return { plays, play, kind: latest.kind }
}

// Hold independent deadlines, not one interval per copy. Only presentation
// actions are eligible, and only the explicit menu can put a member to sleep.
export function useRandomActivity(count: number, free: boolean, paused: boolean,
  play: ReturnType<typeof useGroupActivity>['play']) {
  useEffect(() => {
    if (count === 1 || paused) return
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let timer: number | undefined
    const restart = () => {
      window.clearTimeout(timer)
      if (motion?.matches || document.hidden) return
      const next = () => Date.now() + 5000 + Math.floor(Math.random() * 8000)
      const due = Array.from({ length: free ? count : 1 }, next)
      const tick = () => {
        if (document.hidden) return
        const now = Date.now()
        due.forEach((time, index) => {
          if (time > now) return
          play(toys[Math.floor(Math.random() * toys.length)]!, index, true)
          due[index] = next()
        })
        timer = window.setTimeout(tick, Math.max(0, Math.min(...due) - Date.now()))
      }
      tick()
    }
    restart()
    motion?.addEventListener('change', restart)
    return () => {
      window.clearTimeout(timer)
      motion?.removeEventListener('change', restart)
    }
  }, [count, free, paused, play])
}
