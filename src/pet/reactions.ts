import { openChannel } from '../runtime/channel'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { validCue, withCue, type VisualCue } from '../work/visual'
import { workPoses, type WorkAction } from '../work/model'
import type { ChatActivity } from '../panels/chat/ChatPanel'
import type { Level, QuotaItem } from '../quota/api'
import type { PetId } from '../preview/model'
import type { Visual } from '../profiles/model'
import { listenCalendar } from '../calendar/receipt'
import { actionPose, type Action as Motion, type Pose } from '../appearance/actions'
import type { ReminderApi, Show } from '../reminders/client'

type Action = 'buddy-cheer' | 'buddy-comfort' | 'talking' | WorkAction | Level | Exclude<ChatActivity, 'clear'>
export interface Reaction {
  action: Action
  workCue?: VisualCue
  invite?: boolean
  percent?: number
  item?: QuotaItem
  alert?: Show
  motion?: Motion
}

type Feedback = { pose: Pose; action: string; message: string }
const reactions: Record<Action, Feedback> = {
  ...workPoses,
  'buddy-cheer': { pose: 'happy', action: 'happy', message: '做到了，击个掌！' },
  'buddy-comfort': { pose: 'idle', action: 'listening', message: '我陪着你，歇一会儿吧。' },
  low: { pose: 'tired', action: 'low', message: '额度不多啦' },
  urgent: { pose: 'tired', action: 'low', message: '额度快用完了' },
  empty: { pose: 'sleep', action: 'empty', message: '这项额度已用尽' },
  restored: { pose: 'happy', action: 'restored', message: '额度恢复啦！' },
  talking: { pose: 'idle', action: 'talking', message: '正在朗读…' },
  thinking: { pose: 'idle', action: 'thinking', message: '正在思考…' },
  done: { pose: 'happy', action: 'done', message: '回复好啦！' },
  failed: { pose: 'tired', action: 'tired', message: '回复没成功' },
}

export function describe(reaction: Reaction) {
  const { action, percent, item } = reaction
  const play = reaction.motion ? { ...reactions[action], pose: actionPose(reaction.motion), action: reaction.motion }
    : withCue(reactions[action], reaction.workCue)
  if (reaction.alert?.resource) return { ...play, message: reaction.alert.resource, level: action }
  const amount = percent != null && (action === 'urgent' || action === 'low')
    ? '额度还剩 ' + percent.toLocaleString(undefined, { maximumSignificantDigits: 8 }) + '%' : play.message
  const reset = action !== 'restored' && item?.resetAt && item.resetAt > Date.now()
    ? new Date(item.resetAt).toLocaleString(undefined, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }) + ' 重置' : ''
  const message = [item?.group || item?.id, item?.window, amount, reset].filter(Boolean).join(' · ')
  return { ...play, message, level: action }
}

type Current = Partial<Record<PetId, Reaction>>

export function useReactions() {
  const [current, set] = useState<Current>({})
  const chat = useCallback((id: PetId, action: ChatActivity) => {
    set(old => {
      if (action === 'clear' && old[id]?.alert) return old
      return { ...old, [id]: action === 'clear' ? undefined : { action } }
    })
  }, [])
  const quota = (alert: Show) => {
    const { id, level: action, item, percent, motion } = alert
    set(old => ({ ...old, [id]: { action, percent: percent ?? undefined, item: item ?? undefined,
      motion: motion ?? undefined, alert } }))
  }
  const clearQuota = (id: PetId, ticket: number) => {
    set(old => old[id]?.alert?.ticket === ticket ? { ...old, [id]: undefined } : old)
  }
  const clear = useCallback((id: PetId, effect?: Reaction) => {
    set(old => old[id] && (!effect || effect === old[id]) ? { ...old, [id]: undefined } : old)
  }, [])
  return { current, chat, quota, clearQuota, clear }
}

// Only send an animation name, optional percentage, and visual identity.
// Keep prompts, account references and provider-supplied labels in main.
function channel() {
  try { return openChannel('ai-fairy:reactions:v1') }
  catch { return undefined }
}

function readiness() {
  try { return openChannel('ai-fairy:work-ready:v1') }
  catch { return undefined }
}

const isQuota = (action: string) => ['low', 'urgent', 'empty', 'restored'].includes(action)
const terminal = (action: Action) => action === 'work-done' || action === 'work-failed'
const delivered = new WeakSet<Reaction>()
const duration = (action: Action) => action === 'thinking' || action === 'talking' ? 120_000 : 4500

export function useReactionDisplay(
  pet: Visual, current: Reaction | undefined, visible: boolean,
  clear: (id: PetId, effect: Reaction) => void,
) {
  const { id, revision } = pet
  useEffect(() => {
    if (!current || current.action === 'thinking' || current.action === 'talking' || current.action.startsWith('work-')) return
    const remaining = current.alert ? current.alert.expires - Date.now() : Infinity
    const timer = window.setTimeout(() => clear(id, current), Math.min(duration(current.action), remaining))
    return () => window.clearTimeout(timer)
  }, [id, current, clear])

  useEffect(() => {
    if (!current || isQuota(current.action)) return
    const { action, percent } = current
    const result = terminal(action)
    if (result && delivered.has(current)) return
    if (!visible) {
      if (result) delivered.add(current)
      return
    }
    const bus = channel()
    if (!bus) return
    const work = action.startsWith('work-')
    let live = true
    let sent = false
    const send = () => {
      if (!live || (result && delivered.has(current))) return
      if (result) delivered.add(current)
      sent = true
      bus.postMessage(work ? { id, revision, action, ...(current.workCue ? { cue: current.workCue } : {}) } : { id, revision, action, percent,
        ...(current.motion && { motion: current.motion }) })
    }
    // Let a synchronously retired effect (including Strict Mode) disappear
    // before consuming its only terminal notification.
    if (terminal(action)) void Promise.resolve().then(send)
    else send()
    const ready = work && !result ? readiness() : undefined
    if (ready) {
      // A pet resubscribes after a drag, recording or play action.
      ready.onmessage = ({ data }) => {
        if (data?.id === id && data.revision === revision && data.action === 'ready') send()
      }
    }
    // A navigating workbench can lose its next React commit. The floating
    // window has no work expiry timer of its own, so retire the pose now.
    const retire = () => {
      if (!live) return
      live = false
      ready?.close()
      if (sent) bus.postMessage({ id, revision, action: 'clear' })
      bus.close()
    }
    if (work) window.addEventListener('pagehide', retire)
    return () => {
      window.removeEventListener('pagehide', retire)
      retire()
    }
  }, [id, revision, current, visible])
}

export function useWindowReaction(pet: Visual, blocked: boolean, companionBusy?: RefObject<boolean>, api?: ReminderApi) {
  const [current, setCurrent] = useState<Reaction>()
  const showing = useRef(current)
  showing.current = current
  const unavailable = useRef(blocked)
  unavailable.current = blocked
  const { id, revision } = pet
  useEffect(() => {
    if (blocked) return
    return listenCalendar(revision, () => !document.hidden && !companionBusy?.current &&
      (!showing.current || isQuota(showing.current.action)))
  }, [id, revision, blocked, companionBusy])
  useEffect(() => {
    if (!api) return
    let active = true
    void api.attach(event => {
      if (!active || id !== event.id) return
      if (event.kind === 'clear') {
        setCurrent(old => old?.alert?.ticket === event.ticket ? undefined : old)
        return
      }
      const ready = revision === event.revision && !document.hidden && !unavailable.current && !companionBusy?.current &&
        (!showing.current || isQuota(showing.current.action))
      if (event.kind === 'offer') {
        void api.respond(event.ticket, ready).catch(() => {})
      } else if (ready) {
        setCurrent({ alert: event, action: event.level, percent: event.percent ?? undefined, motion: event.motion ?? undefined })
      }
    }).catch(() => {})
    return () => { active = false }
  }, [api, id, revision, companionBusy])
  useEffect(() => {
    setCurrent(undefined)
    if (blocked) return
    const bus = channel()
    if (!bus) return
    let active = true
    bus.onmessage = ({ data }) => {
      if (!active || document.hidden || data?.id !== id || data.revision !== revision) return
      if (data.action === 'clear') setCurrent(old => old?.alert ? old : undefined)
      else if (typeof data.action === 'string' && Object.hasOwn(reactions, data.action)) {
        // A companion's optional reply must never displace a live desktop
        // reservation, even when the main workbench still sees an idle card.
        if (data.action.startsWith('buddy-') && companionBusy?.current) return
        if (isQuota(data.action)) return
        const workCue = data.action.startsWith('work-') && validCue(data.cue) ? data.cue : undefined
        setCurrent({ action: data.action, workCue })
      }
    }
    // Subscribe once and request the current active pose after a hidden
    // interval. A terminal is never replayed to a newly visible window.
    const resume = () => {
      if (document.hidden) {
        setCurrent(old => old?.action.startsWith('work-') ? undefined : old)
        return
      }
      const ready = readiness()
      ready?.postMessage?.({ id, revision, action: 'ready' })
      ready?.close()
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', resume)
      bus.close()
    }
  }, [id, revision, blocked, companionBusy])

  useEffect(() => {
    // The owning source sends clear on expiry, revocation or replacement.
    if (!current || current.action.startsWith('work-')) return
    const timer = window.setTimeout(() => setCurrent(undefined), current.alert ? current.alert.expires - Date.now() : duration(current.action))
    return () => window.clearTimeout(timer)
  }, [current])
  return !blocked && current ? describe(current) : undefined
}
