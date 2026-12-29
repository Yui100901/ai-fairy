import { useEffect, useRef, useState } from 'react'
import type { Reaction } from '../pet/reactions'
import type { PetId } from '../preview/model'
import { standard, type Settings } from '../social/model'

type Effects = Partial<Record<PetId, Reaction>>
interface Context {
  life?: Settings
  open: PetId[]
  occupied: PetId[]
  muted: boolean
  effects: Effects
}
interface Visit {
  source: PetId
  listener: PetId
  result: Reaction
  until: number
}

// The subscription owns these edge objects across tab and view changes.
// A remount must not re-invite for an edge that was consumed or declined.
const consumed = new WeakSet<Reaction>()

function available({ life, open, occupied, muted, effects }: Context, { source, listener, result, until }: Visit) {
  if (Date.now() >= until || muted || !life || life.config.mode === 'off' || life.config.pauseUntil * 1000 > Date.now() ||
      !open.includes(source) || !open.includes(listener) || source === listener ||
      occupied.includes(source) || occupied.includes(listener) || effects[listener] ||
      effects[source] !== result || document.querySelector('dialog[open]')) return false
  const a = life.config.pets[source] ?? standard
  const b = life.config.pets[listener] ?? standard
  return !a.paused && a.initiate && !b.paused && b.respond &&
    !life.pairs.some(p => p.paused && ((p.a === source && p.b === listener) ||
      (p.b === source && p.a === listener)))
}

// Only the result object from an accepted terminal edge may invite. Consume
// that edge even if nobody is available, never replay it on resume or rebind.
export function useCompanion(context: Context) {
  const [visit, set] = useState<Visit>()
  const next = useRef(0)
  const valid = visit && available(context, visit)
  useEffect(() => {
    if (visit && !valid) set(undefined)
    let picked = false
    for (const source of Object.keys(context.effects)) {
      const result = context.effects[source]
      if (!result?.invite || consumed.has(result)) continue
      consumed.add(result)
      if (result.action !== 'work-done' && result.action !== 'work-failed') continue
      if (picked || visit || Date.now() < next.current) continue
      const until = Date.now() + 2300
      const listener = context.open.find(listener => available(context, { source, listener, result, until }))
      if (!listener) continue
      next.current = Date.now() + 90_000
      picked = true
      set({ source, listener, result, until })
    }
  })
  useEffect(() => {
    if (!visit) return
    const timer = window.setTimeout(() => set(undefined), Math.max(0, visit.until - Date.now()))
    return () => window.clearTimeout(timer)
  }, [visit])
  const [answer, reply] = useState<Visit>()
  useEffect(() => {
    if (!visit) return
    const timer = window.setTimeout(() => {
      if (Date.now() < visit.until) reply(visit)
    }, 650)
    return () => { window.clearTimeout(timer); reply(undefined) }
  }, [visit])
  // Only a short, anonymous pose crosses to the responding window.
  return valid && visit && answer === visit ? {
    id: visit.listener,
    effect: visit.result.action === 'work-done' ? celebrate : comfort,
  } : undefined
}

const celebrate: Reaction = { action: 'buddy-cheer' }
const comfort: Reaction = { action: 'buddy-comfort' }
