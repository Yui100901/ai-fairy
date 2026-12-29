import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getFrame } from '../appearance/frame'
import type { Visual } from '../profiles/model'
import type { AttentionHost } from '../pet/attention'
import { bodyBox, contactPoint, type Ability, type Config, type Preferences, type Settings } from './model'
import { perform, type Cue } from './scene'

type Mine = { prefs: Preferences; ability: Ability | null; social: boolean; reduced: boolean; pauseUntil: number }
type Reply = { beat?: boolean; now: number; cue: Cue | null; walking: boolean; pointer: [number, number] | null }
type Receipt = [number, number, 'ready' | 'done' | 'refuse']
type Action = 'stop' | 'pause' | 'home' | 'fix'
const evade = async (reason: 'flee' | 'escape') => {
  if (reason === 'escape') await invoke('set_pet_interaction', { active: false })
  await invoke<void>('evade', { reason })
}
const control = (action: Action) => invoke<void>('life_control', { action })

// Subscribe before the first read. A delayed reply cannot restore a withdrawn
// permission or a previous profile. Pausing schedules one wakeup, no polling.
function useSnapshot<T extends { pauseUntil?: number; config?: Config }>(enabled: boolean, command: string, key: string) {
  const [value, set] = useState<T>()
  const [failed, fail] = useState(false)
  const retry = useRef<() => Promise<void>>(async () => {})
  useLayoutEffect(() => {
    set(undefined)
    if (!enabled) return
    let live = true, version = 0
    let timer: number | undefined
    const refresh = async () => {
      const order = ++version
      try {
        const data = await invoke<T>(command)
        if (!live || order !== version) return
        window.clearTimeout(timer)
        set(data)
        fail(false)
        const wait = (data.pauseUntil ?? data.config?.pauseUntil ?? 0) * 1000 - Date.now()
        if (wait > 0) timer = window.setTimeout(refresh, Math.min(2_000_000_000, wait + 50))
      } catch {
        if (live && order === version) { set(undefined); fail(true) }
      }
    }
    retry.current = refresh
    const stops = [listen('desktop-life-changed', refresh)]
    if (command === 'desktop_life') stops.push(listen('partners-changed', refresh))
    const unsubscribe: Array<() => void> = []
    for (const stop of stops) void stop.then(off => {
      if (live) unsubscribe.push(off)
      else off()
    }).catch(() => {})
    void Promise.allSettled(stops).then(() => { if (live) void refresh() })
    return () => {
      live = false
      window.clearTimeout(timer)
      unsubscribe.forEach(off => off())
    }
  }, [enabled, command, key])
  return { value, failed, refresh: useCallback(() => retry.current(), []) }
}

export function useLifeSettings(enabled: boolean, rosterRevision: number) {
  const { value, failed, refresh } = useSnapshot<Settings>(enabled, 'desktop_life', String(rosterRevision))
  async function save(config: Config) {
    await invoke('save_life', { config })
    await refresh()
  }
  async function pair(a: string, b: string, action: 'pause' | 'resume' | 'clear') {
    await invoke('manage_pair', { a, b, action })
    await refresh()
  }
  const config = value?.config
  const typing = !!config && !config.reduced && config.pauseUntil * 1000 <= Date.now() &&
    Object.values(config.pets).some(p => p.typing && !p.paused)
  return { value, failed, refresh, save, pair, typing }
}

interface Options {
  enabled: boolean; root: RefObject<HTMLElement | null>; visual: Visual
  busy: boolean; hidden: boolean; compatible: boolean
  original: { left: number; top: number; size: number }
}

export function receiptFor(reply: Reply | undefined, blocked: boolean): Receipt | undefined {
  const cue = reply?.cue
  if (!cue || !reply) return
  const key: [number, number] = [cue.interaction, cue.segment]
  if (blocked) return [...key, 'refuse']
  if (cue.start === null) return [...key, 'ready']
  if (reply.now >= cue.start + cue.duration) return [...key, 'done']
}

export function useLife({ enabled, root, visual, busy, hidden, compatible, original }: Options) {
  const { left, top, size } = original
  const key = [visual.id, visual.revision, visual.packId, visual.appearance].join('/')
  const { value: settings } = useSnapshot<Mine>(enabled, 'my_life', key)
  const [reply, set] = useState<Reply>()
  const touch = useRef(0)
  const blocked = useRef(busy)
  blocked.current = busy
  const head = useCallback(() => { touch.current++ }, [])
  const prefs = settings?.prefs
  const on = !!settings && !settings.prefs.paused && settings.pauseUntil * 1000 <= Date.now()
  const physical = on && !compatible && !settings.reduced
  const sampling = on && !compatible && (settings.social || (physical && (prefs?.gaze || prefs?.flee || prefs?.escape || prefs?.desktopRhythm)))
  useEffect(() => {
    set(undefined)
    if (!sampling || !settings || hidden) return
    let live = true
    let timer: number | undefined
    let previous: Reply | undefined
    let body: number[] | undefined
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const poll = async () => {
      if (!live || document.hidden) return
      const reduced = settings.reduced || !!media?.matches
      try {
        const canvas = root.current?.querySelector<HTMLCanvasElement>('[data-member="0"] canvas')
        const frame = canvas && getFrame(canvas)
        // Freeze the body throughout an action. A fresh bound is required after
        // a resize, a replacement player or a lost frame.
        if (!frame && !blocked.current && !previous?.cue) body = undefined
        else if (frame && !body && !blocked.current && frame.rect.width && frame.rect.height)
          body = bodyBox(frame, size, left, top)
        const point = frame && settings.ability && settings.prefs.lift && contactPoint(frame, settings.ability)
        const busy = blocked.current || !body
        const sample = { revision: visual.revision, body: body ?? null, busy, reduced,
          anchor: point ? [left + point.x * size, top + point.y * size] : null,
          touch: touch.current, receipt: receiptFor(previous, busy) ?? null }
        const result = await invoke<Reply>('life_sample', { sample })
        if (!live) return
        previous = result
        set(old => old && !old.beat && !result.beat && !old.cue && !result.cue && old.walking === result.walking &&
          old.pointer?.[0] === result.pointer?.[0] && old.pointer?.[1] === result.pointer?.[1] ? old : result)
      } catch {
        previous = undefined
        if (live) set(undefined)
      }
      if (live) timer = window.setTimeout(poll, previous?.cue || (!reduced && (settings.prefs.gaze || settings.prefs.flee)) ? 85 : 210)
    }
    void poll()
    return () => {
      live = false
      window.clearTimeout(timer)
      if (document.hidden) void control('stop').catch(() => {})
    }
  }, [sampling, settings, hidden, key, visual.revision, left, top, size, root])

  const cursor = physical && reply?.pointer
  const attention: AttentionHost | undefined = enabled ? { attention: {
    desktopRhythm: !!(physical && prefs?.desktopRhythm),
    typingPulse: physical && prefs?.desktopRhythm && reply?.beat ? reply.now : undefined,
    gaze: !!(physical && prefs?.gaze), typing: !!(on && !settings.reduced && prefs?.typing),
    flee: !!(physical && prefs?.flee && !prefs.fixed), escape: !!(physical && prefs?.escape && !prefs.fixed),
    pointer: cursor ? { x: cursor[0], y: cursor[1] } : null,
  }, evade } : undefined
  const active = !busy && sampling && reply
  const scene = active && reply.cue ? perform(reply.cue, reply.now, !!settings?.reduced ||
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) :
    active && reply.walking ? { action: 'moving' as const, message: '' } : undefined
  return { scene, reserved: !!(active && (reply.cue || reply.walking)), head, attention, prefs, control }
}
