import { setInteraction } from '../pet/interaction'
import { contentBounds } from '../appearance/atomic'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { interactionId } from '../appearance/interactions'
import type { Visual } from '../profiles/model'
import type { ReleaseGrant } from '../pet/gravity'
import type { WallUpdate, WallWatch } from '../pet/dock'
import type { AttentionHost } from '../pet/attention'
import { bodyBox, contactPoint, type Ability, type Config, type Preferences, type Settings } from './model'
import { hangHands, perchBody, type Hands, type Edge, type PerchAction, type Support } from './perch'
import type { ProgramTrack } from '../psychology/social/programs'
import { perform } from './scene'
import { stimulate } from '../psychology/bridge'
import type { MindEvent } from '../psychology/engine'
import { useFirstFrame, visibleFrame, type ClockedCue } from './firstFrame'

type Mine = { muted?: boolean; prefs: Preferences; ability: Ability | null; social: boolean; reduced: boolean; pauseUntil: number }
type Reply = ClockedCue & {
  watch?: { requestMs: number; sulkMs: number }
  program?: ProgramTrack
  psychology?: Pick<MindEvent, 'kind' | 'eventId'>
  wall?: WallUpdate
  goodnight?: number
  goodnightSide?: 'left' | 'right'
  quota?: 'seat' | 'fixed'
  quotaSide?: 'left' | 'right'
  support?: Support
  target?: Edge | 'none'
  baseline?: number
  fall?: boolean; drop?: ReleaseGrant; beat?: boolean; walking: boolean; pointer: [number, number] | null
  ledge?: { anchor?: number; walk?: boolean; climb: boolean; side: 'left' | 'right' | null }
}
type Receipt = [number, number, 'ready' | 'done' | 'refuse']
type Action = 'stop' | 'pause' | 'home' | 'fix' | { regrab: { revision: number } }
const evade = async (reason: 'flee' | 'escape') => {
  if (reason === 'escape') await setInteraction(false)
  await invoke<void>('evade', { reason })
}
const control = (action: Action) => invoke<void>('life_control', { action })

// Desktop notifications are shared by all openings. The two per-pet
// records contain primitives only; compare by value, independent of key order.
function sameFields<T extends object>(a: T | null, b: T | null) {
  if (!a || !b) return a === b
  const keys = Object.keys(a) as (keyof T)[]
  return keys.length === Object.keys(b).length && keys.every(k => a[k] === b[k])
}

function sameMine(a: Mine, b: Mine) {
  return a.muted === b.muted && a.social === b.social && a.reduced === b.reduced && a.pauseUntil === b.pauseUntil &&
    // Only the native player samples the wall policy on the next release.
    // Keep the current placement subscription alive while it is edited.
    sameFields({ ...a.prefs, sideImpact: b.prefs.sideImpact }, { ...b.prefs, sideImpact: b.prefs.sideImpact }) &&
    sameFields(a.ability, b.ability)
}

// Subscribe before the first read. A delayed reply cannot restore a withdrawn
// permission or a previous profile. Pausing schedules one wakeup, no polling.
function useSnapshot<T extends { pauseUntil?: number; config?: Config }>(enabled: boolean, command: 'my_life' | 'desktop_life',
  key: string, same?: (a: T, b: T) => boolean) {
  const [snapshot, set] = useState<{ key: string; data: T; paused: boolean }>()
  const value = enabled && snapshot?.key === key ? snapshot.data : undefined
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
        const data = await invoke<T>(command === 'my_life' ? 'my_life' : 'desktop_life')
        if (!live || order !== version) return
        window.clearTimeout(timer)
        fail(false)
        const wait = (data.pauseUntil ?? data.config?.pauseUntil ?? 0) * 1000 - Date.now()
        // The timestamp itself stays unchanged when a timed pause ends.
        const paused = wait > 0
        set(old => old?.key === key && old.paused === paused && same?.(old.data, data)
          ? old : { key, data, paused })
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
  }, [enabled, command, key, same])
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
  settings?: Mine; pinSummary?: boolean; wall?: WallWatch
  sleepTurn?: number; sleepBlocked?: boolean
  enabled: boolean; root: RefObject<HTMLElement | null>; visual: Visual
  busy: boolean; holdPerch?: boolean; flying?: boolean; hidden: boolean; compatible: boolean
  original: { left: number; top: number; size: number }
}

// Keep visual evidence local to one opening and one segment. A stable
// torso lets the renderer switch clips, but is never proof of playback.
function playbackReceipts() {
  let segment: string | undefined
  let missing: number | undefined
  let played = false
  return (reply: Reply | undefined, blocked: boolean, visible: boolean): Receipt | undefined => {
    const cue = reply?.cue
    const id = cue ? [cue.interaction, cue.segment, cue.role, cue.action, cue.start].join('/') : undefined
    if (segment !== id) {
      segment = id
      missing = undefined
      played = false
    }
    if (!cue || !reply) return
    const key: [number, number] = [cue.interaction, cue.segment]
    if (blocked) return [...key, 'refuse']
    if (cue.start === null) return [...key, visible ? 'ready' : 'refuse']
    const now = performance.now()
    if (missing !== undefined && now - missing >= 350) return [...key, 'refuse']
    if (!visible) {
      missing ??= now
      return
    }
    missing = undefined
    if (reply.now >= cue.start + cue.duration) return [...key, played ? 'done' : 'refuse']
    if (reply.now >= cue.start) played = true
  }
}

function lifeKey(visual: Visual) {
  return [visual.id, visual.revision, visual.packId, visual.appearance].join('/')
}

export function useMyLife(visual: Visual, enabled: boolean) {
  return useSnapshot<Mine>(enabled, 'my_life', lifeKey(visual), sameMine).value
}

export function useLife({ settings, wall, pinSummary, sleepTurn, sleepBlocked, enabled, root, visual, busy, holdPerch, flying, hidden, compatible, original }: Options) {
  const { left, top, size } = original
  const key = lifeKey(visual)
  const [reply, set] = useState<Reply>()
  const touch = useRef(0)
  const precise = useRef(false)
  const placing = useRef(false)
  type Request = { perchAction: PerchAction; sitAnchor?: number; hangHands?: Hands }
  const pending = useRef<Request | undefined>(undefined)
  const [tryingHang, previewHang] = useState(false)
  const [perchNote, note] = useState('')
  const wallWatch = useRef(wall)
  wallWatch.current = wall
  const flight = useRef(flying)
  flight.current = flying
  const blocked = useRef(busy)
  blocked.current = busy
  const holding = useRef(false)
  holding.current = busy && !!holdPerch
  const head = useCallback(() => { touch.current++ }, [])
  const prefs = settings?.prefs
  const on = !!settings && !settings.prefs.paused && settings.pauseUntil * 1000 <= Date.now()
  const physical = on && !compatible && !settings.reduced
  const sampling = on && !compatible && (settings.social || (physical && (prefs?.gravity || prefs?.perch || prefs?.gaze || prefs?.flee || prefs?.escape || prefs?.desktopRhythm)))
  const pin = !!(pinSummary && physical && prefs?.gravity && prefs.pinQuota && !prefs.fixed &&
    !settings.muted && !hidden && !visual.group?.copies.length)
  const attach = useRef(pin)
  attach.current = pin
  const quota = pin ? reply?.quota : undefined
  const active = !busy && sampling && reply
  // Only the original's first confirmed deep frame can invite a partner.
  // Keep reporting the same round as proof of presence, never as a retry.
  const night = !!(sampling && prefs?.goodnight && settings?.social && !settings.muted && !hidden && !sleepBlocked)
  const invitation = useRef({ seen: '', send: false, turn: undefined as number | undefined, generation: 0, allowed: night })
  const presence = useRef<'none' | 'offered' | 'withdraw'>('none')
  useLayoutEffect(() => {
    const next = invitation.current
    next.generation++
    next.allowed = night
    const stage = sleepTurn === undefined ? '' : key + '/' + sleepTurn
    next.turn = night && busy ? sleepTurn : undefined
    if (next.turn === undefined) next.send = false
    if (stage && stage !== next.seen) {
      next.seen = stage
      next.send = next.turn !== undefined
    }
    // A short work cue can start and clear between two polls. Withdraw the
    // previous offer once before announcing availability again, even if the
    // native side was still waiting for the sleeper's confirmation.
    if (presence.current === 'offered' && next.turn === undefined && (busy || !night)) {
      presence.current = 'withdraw'
    }
    if (busy || !night) set(old => old?.goodnight ? { ...old, goodnight: undefined } : old)
  }, [key, sleepTurn, busy, night])
  const goodnight = active && night && !reply.cue && !reply.walking ? reply.goodnight : undefined
  // A suspended IPC channel must not leave a goodnight on screen indefinitely.
  useEffect(() => {
    if (!goodnight) return
    const timer = window.setTimeout(() => {
      set(old => old?.goodnight === goodnight ? { ...old, goodnight: undefined } : old)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [goodnight])
  const perch = !!(physical && prefs?.perch && !prefs.fixed && !visual.group?.copies.length && !hidden)
  const support = perch && !flying && (!busy || holdPerch) && !reply?.cue ? reply?.support : undefined
  function choosePerch(perchAction: PerchAction, sitAnchor?: number) {
    if (!support) return
    note('')
    previewHang(perchAction === 'hang')
    pending.current = { perchAction, ...(perchAction === 'sit' && { sitAnchor }) }
  }
  function placement(value: boolean) {
    placing.current = value
    if (value) { pending.current = undefined; previewHang(false); note('') }
  }
  const scene = active && reply.cue ? perform(reply.cue, reply.now, !!settings?.reduced ||
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, reply.program) :
    active && reply.walking ? { action: 'moving' as const, message: '' } : undefined
  // Ignore a walk cue whose support was already retired. Its direction
  // alone cannot authorize a jump or resume the previous route.
  const stride = active && support && reply.walking && reply.ledge?.walk ? reply.ledge.side ?? undefined : undefined
  const ledge = active && physical && prefs?.perch && !prefs.fixed && !reply.cue && reply.walking && reply.ledge &&
    (!reply.ledge.walk || stride) ? interactionId(stride ? 'ledge-walk' : reply.ledge.climb ? 'ledge-climb' : 'ledge-jump', reply.ledge.side ?? undefined)
    : undefined
  const takeFrame = useFirstFrame(root, scene && active && reply.cue ? reply : undefined)
  useEffect(() => {
    set(undefined)
    pending.current = undefined
    previewHang(false)
    note('')
    if (!sampling || !settings || hidden) return
    let live = true
    let timer: number | undefined
    let previous: Reply | undefined
    const receiptFor = playbackReceipts()
    let body: number[] | undefined
    let quotaBody: number[] | undefined
    let held = false
    let testing: Request | undefined
    let started = 0
    let missingGrip: number | undefined
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const poll = async () => {
      if (!live || document.hidden) return
      const reduced = settings.reduced || !!media?.matches
      try {
        const frame = visibleFrame(root.current)
        // Playback can briefly remove the canvas when returning to idle.
        // Stay busy until the first real frame, without resuming an old route.
        held = !!body && !!settings.prefs.perch && !precise.current && !reduced &&
          (holding.current || (held && !blocked.current && !frame && previous?.support?.pose !== 'hang' && pending.current?.perchAction !== 'hang'))
        // Freeze the body throughout an action. A fresh bound is required after
        // a resize, a replacement player or a lost frame.
        if (!frame && !held && !blocked.current && !flight.current && !previous?.cue && !previous?.ledge && !previous?.support) body = undefined
        else if (frame && !body && (!blocked.current || invitation.current.turn !== undefined) && frame.rect.width && frame.rect.height)
          body = (perch && !reduced ? perchBody : bodyBox)(frame, size, left, top)
        // A torso estimate is fine for discovery but too imprecise for a
        // physical seat. Freeze the measured rest silhouette during throws.
        if (!attach.current || !body || reduced) quotaBody = undefined
        else if (!quotaBody && frame && !blocked.current && !flight.current && !previous?.cue) {
          try {
            const pixels = contentBounds(frame)
            if (pixels) quotaBody = [left + pixels.x * size, top + pixels.y * size, pixels.width * size, pixels.height * size]
          } catch { /* An unreadable frame cannot grant a physical seat. */ }
        }
        const point = frame && settings.ability && (settings.prefs.lift || settings.prefs.catch) && contactPoint(frame, settings.ability)
        const receipt = receiptFor(previous, blocked.current || !body, !!frame)
        const busy = blocked.current || held || !body || receipt?.[2] === 'refuse'
        const terrain = perch && !reduced && !flight.current
        const supported = terrain && !precise.current && (!blocked.current || holding.current) && previous?.support
        if (!supported) { pending.current = undefined; previewHang(false); note('') }
        const request = pending.current
        let command: Request | undefined = !busy ? request : undefined
        if (testing !== request) { testing = undefined; started = 0 }
        if (command?.perchAction === 'hang') {
          // Stop before sampling. Never authorize a grip from a planned clip,
          // the previous stride or a fallback still missing one hand.
          if (!testing) {
            testing = request
            started = performance.now()
            command = { perchAction: 'stop' }
          } else {
            const hands = body && hangHands(frame, size, undefined, { body, top })
            if (hands && !previous?.walking) {
              command = { perchAction: 'hang', hangHands: hands }
              pending.current = undefined
            } else {
              command = undefined
              if (performance.now() - started >= 1800) {
                pending.current = undefined
                previewHang(false)
                note('双手接点不可用，保持原姿势')
              }
            }
          }
        } else if (!busy) pending.current = undefined
        if (supported && supported.pose === 'hang' && !busy && !command && body &&
          !hangHands(frame, size, undefined, { body, top, anchor: supported.anchor })) {
          missingGrip ??= performance.now()
          if (performance.now() - missingGrip >= 350) command = { perchAction: 'leave' }
        } else missingGrip = undefined
        const preview = terrain && placing.current
        const { turn, send, generation, allowed } = invitation.current
        const visible = frame && !preview && allowed &&
          (presence.current !== 'withdraw' || send)
        const sample = { revision: visual.revision, body: body ?? null, busy, reduced,
          ...(quotaBody && { quotaBody }),
          wall: wallWatch.current,
          night: !visible ? undefined : turn !== undefined ? { turn, enter: send }
            : !busy && !previous?.walking && !previous?.cue ? {} : undefined,
          ...command,
          ...(preview && { placement: true }),
          ...(held && { holdPerch: true }),
          ...(precise.current && { precise: true }),
          anchor: point ? [left + point.x * size, top + point.y * size] : null,
          touch: touch.current, receipt: receipt ?? null,
          programFrame: !busy && frame && !reduced && previous?.cue
            ? [previous.cue.interaction, previous.cue.segment, previous.now] : undefined,
          firstFrame: !busy && frame ? takeFrame(previous?.cue) : undefined }
        invitation.current.send = false
        if (sample.night) presence.current = 'offered'
        const data = await invoke<Omit<Reply, 'received'>>('life_sample', { sample })
        if (live && !sample.night) presence.current = 'none'
        const result: Reply = { ...data, received: performance.now() }
        if (generation !== invitation.current.generation || !sample.night || busy) result.goodnight = undefined
        const anchor = result.ledge?.anchor ?? result.support?.anchor
        if (anchor !== undefined && body) result.baseline = (body[1]! - top + body[3]! * anchor) / size
        if (!attach.current || !quotaBody) result.quota = undefined
        else if (result.quota === 'seat') result.baseline = (quotaBody[1]! - top + quotaBody[3]!) / size
        if (!preview || !placing.current) result.target = undefined
        if (!live) return
        if (result.psychology && frame && !settings.muted && !busy) {
          const { kind, eventId } = result.psychology
          void stimulate(visual, kind, eventId)
        }
        if (!result.support || result.cue || (result.ledge && !result.ledge.walk)) {
          pending.current = undefined
          previewHang(false)
          note('')
        } else if (command?.perchAction === 'hang' && !pending.current) previewHang(false)
        previous = result
        set(old => old && !old.fall && !result.fall && !old.beat && !result.beat && !old.cue && !result.cue && old.walking === result.walking &&
          old.wall?.requestId === result.wall?.requestId && old.wall?.near === result.wall?.near &&
          old.goodnight === result.goodnight && old.goodnightSide === result.goodnightSide &&
          old.quota === result.quota && old.quotaSide === result.quotaSide &&
          old.target === result.target && old.baseline === result.baseline &&
          sameFields(old.support ?? null, result.support ?? null) &&
          old.ledge?.walk === result.ledge?.walk && old.ledge?.side === result.ledge?.side && old.ledge?.climb === result.ledge?.climb &&
          old.pointer?.[0] === result.pointer?.[0] && old.pointer?.[1] === result.pointer?.[1] ? old : result)
      } catch {
        previous = undefined
        if (live) { pending.current = undefined; previewHang(false); set(undefined) }
      }
      // Only speed up the short ready barrier. A waiting partner learns of
      // the shared start promptly, without increasing idle work or rerolling.
      const tracking = placing.current || pending.current || previous?.cue || previous?.ledge || (!reduced && (settings.prefs.gaze || settings.prefs.flee))
      if (live) timer = window.setTimeout(poll, previous?.cue?.start === null ? 32 : tracking ? 85 : 210)
    }
    void poll()
    return () => {
      live = false
      window.clearTimeout(timer)
      if (document.hidden) void control('stop').catch(() => {})
    }
  }, [sampling, settings, hidden, perch, key, visual.revision, left, top, size, root, takeFrame])

  const cursor = physical && reply?.pointer
  const attention: AttentionHost | undefined = enabled ? { attention: {
    caress: !!(physical && !settings.muted && prefs?.caress),
    desktopRhythm: !!(physical && prefs?.desktopRhythm),
    typingPulse: physical && prefs?.desktopRhythm && reply?.beat ? reply.now : undefined,
    gaze: !!(physical && prefs?.gaze), typing: !!(on && !settings.reduced && prefs?.typing),
    flee: !!(physical && prefs?.flee && !prefs.fixed), escape: !!(physical && prefs?.escape && !prefs.fixed),
    pointer: cursor ? { x: cursor[0], y: cursor[1] } : null,
  }, evade } : undefined
  const watch = active && prefs?.affection && reply.cue?.action === 'watch' && reply.cue.role === 1
    ? { id: reply.cue.interaction, playing: !!scene, ...reply.watch } : undefined
  const affection = !!(physical && settings.social && !settings.muted && prefs?.affection)
  return { scene, quota, quotaSide: quota ? reply?.quotaSide : undefined,
    goodnight, goodnightSide: goodnight ? reply?.goodnightSide : undefined,
    wall: reply?.wall, ledge, stride, precise, perch, support, choosePerch, placement,
    target: perch && busy && placing.current ? reply?.target : undefined,
    tryingHang: !!support && tryingHang, perchNote: support && perchNote,
    baseline: (support && !reply?.ledge) || ledge || quota === 'seat' ? reply?.baseline : undefined,
    assisting: !!(active && reply.cue?.relay), lost: active && reply.fall ? reply.drop : undefined, reserved: !!(active && (reply.cue || reply.walking || goodnight)), head, attention, prefs, control,
    watch, affection, paused: !!settings && !on, reduced: !!settings?.reduced, quiet: !!settings?.muted, gravity: !!(physical && prefs?.gravity && !prefs.fixed) }
}
