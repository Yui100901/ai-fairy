import { useLayoutEffect, useState, type RefObject } from 'react'
import type { Gaze } from '../appearance/actions'
import type { ActionId } from '../appearance/actionProtocol'
import type { Visual } from '../profiles/model'
import { openChannel } from '../runtime/channel'
import { validProp, validReference, type SingleProp } from '../runtime/single'

export interface ReplyFrame {
  action: ActionId
  sourceId: string
  member: 0
  round: number
  expires: number
  prop?: SingleProp
  gaze?: Gaze
  message?: never
}

export function replyChannel({ id, revision }: Pick<Visual, 'id' | 'revision'>) {
  if (typeof window.BroadcastChannel === 'function') return openChannel('ai-fairy:reply:' + id + ':' + revision)
}

function valid(frame: ReplyFrame, ttl: number) {
  return ttl > 0 && ttl <= 12_000 && Number.isSafeInteger(frame.expires) && frame.member === 0 &&
    Number.isSafeInteger(frame.round) && validReference(frame.sourceId + '/' + frame.action) &&
    !frame.message && (!frame.prop || validProp(frame.prop)) &&
    (!frame.gaze || Math.abs(frame.gaze.x) === 1 && frame.gaze.y === 0)
}

// Never queue a reply behind an interaction or a reservation. Clear on a
// missed stop event as well as explicit cancellation from the chat surface.
export function useReplyFrame({ id, revision }: Visual, blocked: boolean, reserved: RefObject<boolean>) {
  const [frame, show] = useState<ReplyFrame>()
  useLayoutEffect(() => {
    if (blocked) return
    const bus = replyChannel({ id, revision })
    if (!bus) return
    let timer: number
    bus.onmessage = ({ data }: MessageEvent<ReplyFrame | null>) => {
      if (data === null || reserved.current) {
        window.clearTimeout(timer)
        show(undefined)
        return
      }
      const ttl = data?.expires - Date.now()
      if (!data || !valid(data, ttl)) return
      window.clearTimeout(timer)
      show(data)
      timer = window.setTimeout(() => show(undefined), ttl)
    }
    return () => {
      bus.close()
      window.clearTimeout(timer)
      show(undefined)
    }
  }, [blocked, id, revision, reserved])
  return blocked ? undefined : frame
}
