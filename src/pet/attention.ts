import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { localSignal } from '../runtime/signals'
import { useTypingEcho } from './typing'
import type { Gaze } from '../appearance/actions'

// The host supplies effective permissions and local CSS coordinates only.
// No samples are stored in the visual profile, a log, or a shared frame.
export interface Attention {
  caress?: boolean
  gaze: boolean
  flee: boolean
  typing: boolean
  escape: boolean
  pointer?: { x: number; y: number } | null
  desktopRhythm?: boolean
  typingPulse?: number
}
export interface AttentionHost {
  attention?: Attention
  evade?: (reason: 'flee' | 'escape') => Promise<void>
}

type Member = { left: number; top: number; size: number }
interface State {
  owner?: string
  blocked: boolean
  dragging?: boolean
  compatible: boolean
  grouped: boolean
  hovered: boolean
  pressed: RefObject<unknown>
  revision: string
}

function relative(pointer: Attention['pointer'], member: Member) {
  if (!pointer || !Number.isFinite(member.size) || member.size <= 0) return
  const x = (pointer.x - member.left) / member.size - .5
  const y = (pointer.y - member.top) / member.size - .44
  const distance = Math.hypot(x, y)
  if (Number.isFinite(distance)) return { x, y, distance }
}

export function gazeTarget(point: Attention['pointer'], member: Member): Gaze | undefined {
  const local = relative(point, member)
  if (!local || local.distance > 4) return
  if (local.distance <= .04) return { x: 0, y: 0 }
  // A dead zone avoids jitter near the eyes. Fade out by four body lengths.
  const scale = Math.min(1, (local.distance - .04) / .75, 4 - local.distance) / local.distance
  const axis = (v: number) => Math.trunc(v * scale * 64) / 64
  return { x: axis(local.x), y: axis(local.y) }
}

function useGaze(enabled: boolean, target?: Gaze) {
  const [gaze, set] = useState<Gaze>()
  const current = useRef<Gaze>(undefined)
  const x = target?.x, y = target?.y
  useLayoutEffect(() => {
    if (!enabled) {
      current.current = undefined
      set(undefined)
      return
    }
    let timer: number | undefined
    const step = () => {
      const last = current.current
      const dx = (x ?? 0) - (last?.x ?? 0), dy = (y ?? 0) - (last?.y ?? 0)
      if (Math.hypot(dx, dy) < .035) {
        current.current = x === undefined || y === undefined ? undefined : { x, y }
      } else {
        current.current = { x: (last?.x ?? 0) + dx * .58, y: (last?.y ?? 0) + dy * .58 }
        timer = window.setTimeout(step, 100)
      }
      set(current.current)
    }
    step()
    return () => window.clearTimeout(timer)
  }, [enabled, x, y])
  return enabled ? gaze : undefined
}

function useMotion(enabled: boolean) {
  const [reduce, set] = useState(() => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  useLayoutEffect(() => {
    if (!enabled) return
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const update = () => set(!!motion?.matches)
    update()
    motion?.addEventListener('change', update)
    return () => motion?.removeEventListener('change', update)
  }, [enabled])
  return !reduce
}

// Require an actual far-to-near approach. A failed roll consumes this
// opportunity too. Neither mounting under a cursor nor hovering can retry.
function useFlee(enabled: boolean, host: AttentionHost | undefined, member: Member, state: State) {
  const signal = useMemo(() => localSignal(state.owner ?? 'local', 'attention.near'), [state.owner])
  const armed = useRef(false)
  const next = useRef(0)
  const distance = relative(host?.attention?.pointer, member)?.distance
  const evade = host?.evade
  const { revision, hovered, pressed } = state
  useLayoutEffect(() => { armed.current = false }, [signal, revision])
  useLayoutEffect(() => {
    if (!enabled || !evade || hovered || pressed.current || distance === undefined || document.hidden) {
      armed.current = false
      return
    }
    if (distance >= 1.5) armed.current = true
    if (!armed.current || distance > .85) return
    armed.current = false
    // A fast approach may have reached the pet already. Leave the target
    // still for a click even if the mouseenter notification has not arrived.
    const now = Math.trunc(performance.now())
    if (distance <= .55 || now < next.current || !signal.instant(now) || Math.random() >= .2) return
    next.current = now + 25_000
    void evade('flee').catch(() => {}) // The host can reject an unsafe path.
  }, [enabled, evade, distance, hovered, pressed, signal])
}

function useEscape(enabled: boolean, { owner, revision }: State, evade: AttentionHost['evade']) {
  // A held pointer from an earlier permission or opening must not acquire
  // a fresh grant just because the user later enabled the feature again.
  const signal = useMemo(() => localSignal(owner ?? 'local', 'attention.drag'), [owner, revision, enabled])
  const next = useRef(0)
  const [struggling, set] = useState(false)
  const active = useRef(false)
  const permission = useRef<{ signal: typeof signal; evade: NonNullable<typeof evade> }>(undefined)
  useLayoutEffect(() => {
    permission.current = enabled && evade ? { signal, evade } : undefined
    return () => { permission.current = undefined }
  }, [enabled, evade, signal])
  useLayoutEffect(() => {
    active.current = false
    set(false)
    return () => signal.end(Math.trunc(performance.now()))
  }, [signal])

  return {
    struggling: enabled && struggling,
    attempt() {
      if (permission.current?.signal !== signal || document.hidden) return
      const now = Math.trunc(performance.now())
      if (now < next.current || signal.live(now) || !signal.extend(now, now + 30_000) || Math.random() >= .25) return
      next.current = now + 30_000
      active.current = true
      set(true)
    },
    release(confirmed: boolean) {
      if (permission.current?.signal !== signal) return false
      const now = Math.trunc(performance.now())
      const escape = confirmed && active.current && !document.hidden && !!signal.live(now)
      signal.end(now)
      active.current = false
      set(false)
      if (escape) void permission.current.evade('escape').catch(() => {})
      return escape
    },
  }
}

export function useAttention(host: AttentionHost | undefined, member: Member, state: State) {
  const input = host?.attention
  const motion = useMotion(!!input)
  const idle = motion && !state.blocked
  const gaze = useGaze(idle && !state.compatible && !!input?.gaze, gazeTarget(input?.pointer, member))
  useFlee(idle && !state.grouped && !state.compatible && !!input?.flee, host, member, state)
  const typing = useTypingEcho(idle && !!(input?.typing || input?.desktopRhythm), input?.typingPulse,
    !!input?.typing, { owner: state.owner, revision: state.revision, desktop: !!input?.desktopRhythm })
  const allowEscape = motion && (idle || !!state.dragging) && !state.grouped && !state.compatible && !!input?.escape
  const escape = useEscape(allowEscape, state, host?.evade)
  return { gaze, typing, motion, caress: motion && !!input?.caress && !state.compatible, escape: allowEscape ? escape : undefined }
}
