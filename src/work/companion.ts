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
}

function available({ life, open, occupied, muted, effects }: Context, { source, listener, result }: Visit) {
  if (muted || !life || life.config.mode === 'off' || life.config.pauseUntil * 1000 > Date.now() ||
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
  const seen = useRef(new WeakSet<Reaction>())
  const next = useRef(0)
  const valid = visit && available(context, visit)
  useEffect(() => {
    if (visit && !valid) set(undefined)
    let picked = false
    for (const source of Object.keys(context.effects)) {
      const result = context.effects[source]
      if (!result?.invite || seen.current.has(result)) continue
      seen.current.add(result)
      if (picked || visit || Date.now() < next.current) continue
      const listener = context.open.find(listener => available(context, { source, listener, result }))
      if (!listener) continue
      next.current = Date.now() + 90_000
      picked = true
      set({ source, listener, result })
    }
  })
  useEffect(() => {
    if (!visit) return
    const timer = window.setTimeout(() => set(undefined), 2300)
    return () => window.clearTimeout(timer)
  }, [visit])
  const [answer, reply] = useState<Visit>()
  useEffect(() => {
    if (!visit) return
    const timer = window.setTimeout(() => reply(visit), 650)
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
