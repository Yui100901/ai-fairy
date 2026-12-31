import { useCallback, useLayoutEffect, useRef } from 'react'
import type { InteractionMap } from '../profiles/model'
import { partSignal, sameHit, type MemberHit, type PartSignal } from './gesture'

type Position = { currentTarget: HTMLButtonElement; clientX: number; clientY: number }
interface Pending {
  hit: MemberHit
  position: Position
  count: number
  chat: boolean
  timer?: number
}

// Reserve only sequences declared for this part. No click, local mood or
// animation is committed until the competing gestures have been resolved.
export function usePartClicks(key: string, blocked: boolean, map: InteractionMap | undefined,
  pick: (position: Position) => MemberHit | null, commit: (point: MemberHit, signal?: PartSignal) => void,
  chat: (member: number) => void) {
  const pending = useRef<Pending>(undefined)
  const live = useRef({ pick, commit, chat, map })
  useLayoutEffect(() => { live.current = { pick, commit, chat, map } })
  const cancel = useCallback(() => {
    window.clearTimeout(pending.current?.timer)
    pending.current = undefined
  }, [])
  useLayoutEffect(() => cancel, [key, blocked, cancel])

  function press(point: MemberHit) {
    // A second press can turn into a drag, a long hold or a cancellation.
    // Keep the count but never fire a single while that button is held.
    if (sameHit(pending.current?.hit, point)) window.clearTimeout(pending.current?.timer)
    else cancel()
  }
  function tap(point: MemberHit, { currentTarget, clientX, clientY }: Position, canChat: boolean) {
    const single = partSignal(point, map, 'tap')
    const double = partSignal(point, map, 'double')
    const repeat = partSignal(point, map, 'repeat')
    if (!single && !double && !repeat) return false
    if (blocked) return true
    const previous = pending.current
    const count = previous && sameHit(previous.hit, point) ? previous.count + 1 : 1
    cancel()
    if (repeat && count >= 3) commit(point, repeat)
    else if (!repeat && double && count >= 2) commit(point, double)
    else if (!repeat && !double && !canChat) commit(point, single)
    else {
      // Keep just the last confirmed point locally. Recheck the actual
      // frame on expiry, including occlusion and transparent holes.
      const next: Pending = { hit: point, position: { currentTarget, clientX, clientY }, count, chat: false }
      pending.current = next
      next.timer = window.setTimeout(() => {
        if (pending.current !== next) return
        cancel()
        const current = live.current
        if (document.hidden || !currentTarget.isConnected || !sameHit(point, current.pick(next.position))) return
        if (next.chat) return current.chat(point.member)
        const signal = count === 2 && double ? double : single
        if (signal && !partSignal(point, current.map, signal.gesture)) return
        current.commit(point, signal)
      }, 500)
    }
    return true
  }
  function claimsDouble(point: MemberHit) {
    if (partSignal(point, map, 'double')) return true
    const next = pending.current
    if (next && sameHit(next.hit, point) && next.count === 2 && partSignal(point, map, 'repeat')) {
      next.chat = true
      return true
    }
    cancel()
    return false
  }
  return { press, tap, claimsDouble, cancel }
}
