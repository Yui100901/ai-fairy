import { napStage, nextNap, waking, type Nap, type NapStage } from './nap'
import { toys } from './shortcutCatalog'
import { useCallback, useEffect, useState } from 'react'
import { feedback, type Activity } from './Play'

interface Play {
  kind: Activity
  hotspot?: string
  nap?: Nap
  turn: number
  automatic: boolean
  until: number
}

const idle: Play = { kind: 'idle', turn: 0, automatic: false, until: Infinity }

// Keep rounds unique across player remounts (recording, a new appearance).
let turn = 0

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
  const play = useCallback((kind: Activity, target?: number, automatic = false, hotspot?: string) => {
    const now = Date.now()
    const next: Play = kind === 'idle' ? idle : { kind, turn: ++turn, automatic, hotspot,
      ...(kind === 'sleep' ? napStage('sleep-enter', now) : { until: now + (feedback[kind].ms ?? Infinity) }) }
    setPlays(current => current.map((old, i) => {
      if (free && target !== undefined && i !== target) return old
      if (automatic && old.kind !== 'idle') return old
      return next
    }))
  }, [free])

  const finishTouch = useCallback((round: number) => {
    setPlays(current => current.map(item => item.hotspot && item.turn === round ? idle : item))
  }, [])

  const wake = useCallback((target: number) => {
    const now = Date.now()
    setPlays(current => current.map((old, i) => !old.nap || waking(old.nap.stage) ||
      (free && i !== target) ? old : { ...old, ...napStage('sleep-call', now) }))
  }, [free])

  const painted = useCallback((turn: number, stage: NapStage) => {
    setPlays(current => current.map(old => {
      if (old.turn !== turn || old.nap?.stage !== stage || old.nap.painted) return old
      if (stage === 'return') return idle
      return { ...old, until: old.nap.due, nap: { ...old.nap, painted: true } }
    }))
  }, [])

  const cancelNaps = useCallback(() => {
    setPlays(current => current.some(p => p.nap) ? current.map(p => p.nap ? idle : p) : current)
  }, [])

  const expiry = Math.min(...plays.map(item => item.until))
  useEffect(() => {
    if (!Number.isFinite(expiry)) return
    const timer = window.setTimeout(() => {
      // Coarse system clocks can report a time just before our deadline.
      const now = Math.max(expiry, Date.now())
      setPlays(current => current.map(item => {
        if (item.until > now) return item
        const next = item.nap && nextNap(item.nap.stage, now)
        return next ? { ...item, ...next } : idle
      }))
    }, Math.max(0, expiry - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiry])

  // Only deliberate interactions compete with paper, chat and quota cues.
  const latest = plays.reduce((best, item) => !item.automatic && item.turn > best.turn ? item : best, idle)
  const original = plays[0]!
  const nap = original?.nap
  const sleepEvent = nap && nap.stage !== 'return' && (nap.stage !== 'sleep-deep' || nap.painted)
    ? { stage: nap.stage, round: original.turn } : undefined
  return { plays, play, kind: latest.kind, latest, wake, painted, finishTouch, cancelNaps, sleepEvent }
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
