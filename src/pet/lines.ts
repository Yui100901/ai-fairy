import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Visual } from '../profiles/model'
import { actions } from '../studio/model'
import { validProp, validReference } from '../runtime/single'
import type { WindowCue } from '../studio/scenes'
import { useEnvironment } from '../runtime/environment'
import { feedback, type Activity } from './Play'

// The whole window shares a single cue. Only the host selects a line,
// owns cooldowns and plays a voice, regardless of the number of surfaces.
export function useWindowLines({ id, revision, group }: Visual, enabled: boolean, blocked: boolean) {
  const env = useEnvironment()
  const [cue, setCue] = useState<WindowCue>()
  const bus = useRef<BroadcastChannel>(undefined)
  const paused = useRef(blocked)
  const landing = useRef<{ eventId: string; mapped: boolean }>(undefined)
  const count = 1 + (group?.copies.length ?? 0)

  useLayoutEffect(() => {
    setCue(undefined)
    landing.current = undefined
    if (!enabled) return
    const channel = env.channel(id, revision)
    if (!channel) return
    bus.current = channel
    const unwatch = env.watch(() => {
      if (!env.visible()) {
        setCue(undefined)
        channel.postMessage({ type: 'stop' })
      }
    })
    channel.onmessage = ({ data }) => {
      if (bus.current !== channel) return
      if (data?.type === 'ready') channel.postMessage({ type: 'state', blocked: paused.current })
      if (data?.type === 'clear') setCue(undefined)
      if (data?.type !== 'show' || paused.current || !env.visible() ||
        typeof data.action !== 'string' ||
        (data.prop !== undefined && (!data.sourceId || !validProp(data.prop))) ||
        (data.sourceId === undefined ? !Object.hasOwn(actions, data.action) :
          typeof data.sourceId !== 'string' || !validReference(data.sourceId + '/' + data.action) ||
          !Number.isSafeInteger(data.round) || data.round < 0) ||
        typeof data.message !== 'string' || data.message.length > 400 ||
        !Number.isInteger(data.member) || data.member < 0 || data.member >= count ||
        !Number.isFinite(data.expires) || data.expires <= env.now() || data.expires > env.now() + 12_000) return
      if (data.landingEventId !== undefined) {
        // A generic landing line can outlast the physical pose by several
        // seconds. Keep its text and speech but never replay its pose later.
        if (!landing.current || data.landingEventId !== landing.current.eventId) return
        if (landing.current.mapped) return setCue({ ...data, action: 'idle' })
      }
      setCue(data)
    }
    return () => {
      unwatch()
      bus.current = undefined
      channel.close()
    }
  }, [env, id, revision, enabled, count])

  useLayoutEffect(() => {
    paused.current = blocked
    if (blocked) setCue(undefined)
    bus.current?.postMessage({ type: 'state', blocked })
  }, [env, blocked, enabled, id, revision, count])

  useLayoutEffect(() => {
    if (!cue) return
    const timer = env.delay(() => setCue(undefined), Math.max(0, cue.expires - env.now()))
    return () => env.cancel(timer)
  }, [cue, env])

  const gesture = useCallback((kind: Activity, member = 0, mapped = false) => {
    const scene = kind === 'dizzy' ? 'land' : kind === 'head' || kind === 'land' ? kind : feedback[kind].toy ? 'play' : undefined
    // If the event is cooling down, the host keeps the previous
    // presentation. Only clear it when the scheduler actually interrupts.
    if (!scene) setCue(undefined)
    const eventId = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(3)).join('-')
    landing.current = scene === 'land' ? { eventId, mapped } : undefined
    const at = env.now()
    bus.current?.postMessage(scene ? { type: 'gesture', scene, member, eventId, at, expires: at + 3000 } : { type: 'stop' })
  }, [env])
  return { cue: blocked ? undefined : cue, gesture }
}
