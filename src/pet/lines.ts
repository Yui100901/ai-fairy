import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Visual } from '../profiles/model'
import { actions } from '../studio/model'
import { lineChannel, type WindowCue } from '../studio/scenes'
import { feedback, type Activity } from './Play'

// The whole window shares a single cue. Only the workbench selects a line,
// owns cooldowns and plays a voice, regardless of the number of surfaces.
export function useWindowLines({ id, revision, group }: Visual, enabled: boolean, blocked: boolean) {
  const [cue, setCue] = useState<WindowCue>()
  const bus = useRef<BroadcastChannel>(undefined)
  const paused = useRef(blocked)
  const count = 1 + (group?.copies.length ?? 0)

  useLayoutEffect(() => {
    if (!enabled) return
    const channel = lineChannel(id, revision)
    if (!channel) return
    bus.current = channel
    setCue(undefined)
    channel.onmessage = ({ data }) => {
      if (bus.current !== channel) return
      if (data?.type === 'ready') channel.postMessage({ type: 'state', blocked: paused.current })
      if (data?.type === 'clear') setCue(undefined)
      if (data?.type !== 'show' || paused.current || document.hidden ||
        typeof data.action !== 'string' || !Object.hasOwn(actions, data.action) ||
        typeof data.message !== 'string' || data.message.length > 400 ||
        !Number.isInteger(data.member) || data.member < 0 || data.member >= count ||
        !Number.isFinite(data.expires) || data.expires <= Date.now() || data.expires > Date.now() + 12_000) return
      setCue(data)
    }
    return () => {
      bus.current = undefined
      channel.close()
    }
  }, [id, revision, enabled, count])

  useLayoutEffect(() => {
    paused.current = blocked
    if (blocked) setCue(undefined)
    bus.current?.postMessage({ type: 'state', blocked })
  }, [blocked, enabled, id, revision, count])

  useLayoutEffect(() => {
    if (!cue) return
    const timer = window.setTimeout(() => setCue(undefined), Math.max(0, cue.expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [cue])

  const gesture = useCallback((kind: Activity, member = 0) => {
    const scene = kind === 'head' || kind === 'land' ? kind : feedback[kind].toy ? 'play' : undefined
    // If the event is cooling down, the workbench keeps the previous
    // presentation. Only clear it when the scheduler actually interrupts.
    if (!scene) setCue(undefined)
    bus.current?.postMessage(scene ? { type: 'gesture', scene, member } : { type: 'stop' })
  }, [])
  return { cue: blocked ? undefined : cue, gesture }
}
