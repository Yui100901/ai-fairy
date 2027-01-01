import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { getFrame } from '../appearance/frame'
import { ACTION_ID, normalizeLegacyActionId } from '../appearance/actionProtocol'
import type { Visual } from '../profiles/model'
import { actions, newId, type LineStage } from '../studio/model'
import { validProp, validReference } from '../runtime/single'
import type { WindowCue } from '../studio/scenes'
import { useEnvironment } from '../runtime/environment'
import { touchTrace } from '../runtime/touchTrace'
import { feedback, type Activity } from './Play'
import type { PartSignal } from './gesture'
import { isShortcut } from './shortcutCatalog'

function validToy(value:unknown,action:string) {
  return typeof value === 'string' && isShortcut(value) && feedback[value].toy &&
    feedback[value].action === action && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

export interface LinePhase { stage: LineStage; round: number }

// The whole window shares a single cue. Only the host selects a line,
// owns cooldowns and plays a voice, regardless of the number of surfaces.
export function useWindowLines({ id, revision, group }: Visual, enabled: boolean, blocked: boolean,
  phase?: LinePhase, hardBlocked = blocked, awake?: string, allowReceipt = false) {
  const env = useEnvironment()
  const [cue, setCue] = useState<WindowCue>()
  const bubble = useRef<HTMLSpanElement>(null)
  const bus = useRef<BroadcastChannel>(undefined)
  const paused = useRef(blocked)
  const silent = useRef(hardBlocked)
  const receiving = useRef(allowReceipt)
  useLayoutEffect(() => { receiving.current = allowReceipt }, [allowReceipt])
  const available = useRef(awake)
  // A sleeping free member must not wake to a generic line. A silent
  // native toy may still play on another member whose body is idle.
  const freeToy = (cue?: WindowCue) => !!cue?.shortcut && available.current?.[cue.member] === '1'
  const landing = useRef<{ eventId: string; mapped: boolean }>(undefined)
  const interaction = useRef<string>(undefined)
  const heldPhase = useRef<{ eventId: string; resume: () => void }>(undefined)
  // Pending body replies share a presentation across all members. A new
  // hotspot request may be rejected, so only a shown plan retires older IDs.
  const touch = useRef<{ member: number; eventId: string }[]>(undefined)
  // Reply capability scoped to one member, revision and visible contact.
  const parts = useRef(new Map<string, {member:number; until:number; round?:number; release:boolean}>())
  function markPart(eventId:string, member:number, until:number, part:PartSignal) {
    const ledger=parts.current
    for (const [id,entry] of ledger) if (entry.until<=env.now()) ledger.delete(id)
    if (ledger.size>=32) ledger.delete(ledger.keys().next().value!)
    ledger.set(eventId,{member,until,release:part.gesture==='release'})
  }
  const issued = useRef(new Map<LineStage, number>())
  const serial = useRef(0)
  const count = 1 + (group?.copies.length ?? 0)

  useLayoutEffect(() => {
    setCue(undefined)
    painted.current = undefined
    landing.current = interaction.current = undefined
    touch.current = undefined
    parts.current.clear()
    issued.current.clear()
    if (!enabled) return
    const channel = env.channel(id, revision)
    if (!channel) return
    bus.current = channel
    const unwatch = env.watch(() => {
      if (!env.visible()) {
        interaction.current = landing.current = undefined
        touch.current = undefined
        parts.current.clear()
        setCue(undefined)
        channel.postMessage({ type: 'stop' })
      }
    })
    channel.onmessage = ({ data }) => {
      if (bus.current !== channel) return
      if (data?.type === 'ready') channel.postMessage({ type: 'state', blocked: paused.current, hardBlocked: silent.current, awake: available.current })
      if (data?.type === 'clear') setCue(undefined)
      if (data?.type === 'release-declined' && data.eventId === interaction.current) {
        const entry = parts.current.get(data.eventId)
        if (!entry?.release || entry.member !== data.member || entry.round !== undefined) return
        parts.current.delete(data.eventId)
        if (heldPhase.current?.eventId === data.eventId) heldPhase.current?.resume()
        return
      }
      if (data?.type !== 'show' || silent.current || !env.visible()) return
      const pending = touch.current
      const index = pending?.findIndex(p => p.member === data.member && p.eventId === data.interactionId) ?? -1
      const entry=parts.current.get(data.partReceipt)
      const authorized=!!entry && entry.member===data.member && data.confirm===true &&
        Number.isSafeInteger(data.round) && data.round>0 &&
        (entry.round===undefined ? entry.until>env.now() : entry.round===data.round)
      const detail=data.interactionId!==undefined && authorized && data.partReceipt===data.interactionId
      if (
        (data.partReceipt!==undefined && !authorized) ||
        (data.interactionId !== undefined
          ? (pending ? index < 0 && !(detail && data.interactionId===interaction.current) :
            data.interactionId !== interaction.current) || (data.textOnly !== true && !detail)
          : paused.current && !freeToy(data)) ||
        typeof data.action !== 'string' ||
        (data.shortcut !== undefined && !validToy(data.shortcut,data.action)) ||
        (data.prop !== undefined && (!data.sourceId || !validProp(data.prop))) ||
        (data.packBinding ? !authorized || !ACTION_ID.test(data.action) || data.sourceId!==undefined :
          data.sourceId === undefined ? !Object.hasOwn(actions, data.action) :
          typeof data.sourceId !== 'string' || !validReference(data.sourceId + '/' + data.action) ||
          !Number.isSafeInteger(data.round) || data.round < 0) ||
        typeof data.message !== 'string' || data.message.length > 400 ||
        !Number.isInteger(data.member) || data.member < 0 || data.member >= count ||
        !Number.isFinite(data.expires) || data.expires <= env.now() || data.expires > env.now() + 12_000) return
      if (data.landingEventId !== undefined) {
        // A generic landing line can outlast the physical pose by several
        // seconds. Keep its text and speech but never replay its pose later.
        if (!landing.current || data.landingEventId !== landing.current.eventId) return
        if (landing.current.mapped) return setCue({ ...data, action: 'idle', textOnly: true })
      }
      // Once shown, the same or any earlier reply must not replace it.
      if (pending && index >= 0) {
        for (const earlier of pending.slice(0,index)) parts.current.delete(earlier.eventId)
        pending.splice(0, index + 1)
        interaction.current = data.interactionId
      }
      if(entry) entry.round=data.round
      setCue(data)
    }
    return () => {
      unwatch()
      if (interaction.current) channel.postMessage({ type: 'retire', eventId: interaction.current })
      bus.current = undefined
      channel.close()
    }
  }, [env, id, revision, enabled, count])

  useLayoutEffect(() => {
    paused.current = blocked
    available.current = awake
    silent.current = hardBlocked
    if (hardBlocked) {
      interaction.current = landing.current = undefined
      touch.current = undefined
      parts.current.clear()
      setCue(undefined)
    } else if (blocked) setCue(previous => previous?.interactionId || freeToy(previous) ? previous : undefined)
    bus.current?.postMessage({ type: 'state', blocked, hardBlocked, awake })
  }, [env, blocked, hardBlocked, enabled, id, revision, count, awake])

  useLayoutEffect(() => {
    if (!cue) return
    const timer = env.delay(() => setCue(undefined), Math.max(0, cue.expires - env.now()))
    return () => env.cancel(timer)
  }, [cue, env])

  const detail = useCallback((stage: LineStage, round: number, hotspot?: string, member = 0, part?: PartSignal, at = env.now()) => {
    const receipt = part?.gesture === 'prop' && receiving.current
    if (!bus.current || (silent.current && !receipt) || !env.visible() || issued.current.get(stage) === round ||
      env.now() >= at + 1200) return
    issued.current.set(stage, round)
    landing.current = undefined
    const eventId = newId()
    if (stage === 'body' && (hotspot || part)) {
      // Retire the initial or last shown interaction on unmount, even if
      // another pointer input was rejected without a reply.
      if (!touch.current || part?.gesture === 'release') {
        touch.current = []
        interaction.current = eventId
      }
      touch.current.push({ member, eventId })
      if (touch.current.length > 32) touch.current.shift() // Same bound as the native ticket pool.
    } else {
      touch.current = undefined
      interaction.current = eventId
    }
    if (stage === 'body') touchTrace(eventId)?.('sent')
    if (part) markPart(eventId,member,at+1200,part)
    bus.current.postMessage({ type: 'interaction', stage, round, hotspot, member, eventId, at, expires: at + 1200,
      ...(part && { partId: part.partId, gesture: part.gesture }) })
    return eventId
  }, [env])

  const active = useRef<string>(undefined)
  useLayoutEffect(() => {
    // The initial flight pose is part of the same release. A collision,
    // landing, new drag or hard block still retires the old interaction.
    const eventId = interaction.current
    const contact = eventId && parts.current.get(eventId)
    if (phase && eventId && contact && contact.release && contact.until > env.now() &&
      (phase.stage === 'release' || phase.stage === 'airborne' || phase.stage === 'falling')) {
      // A disabled or unavailable part must not silence the current phase.
      // Resume at most that one fact, with its original deadline.
      const at = env.now()
      heldPhase.current = { eventId, resume() {
        active.current = detail(phase.stage, phase.round, undefined, 0, undefined, at)
      } }
      return () => { heldPhase.current = undefined }
    }
    if (phase) active.current = detail(phase.stage, phase.round)
    else if (active.current && active.current === interaction.current) {
      bus.current?.postMessage({ type: 'retire', eventId: active.current })
      interaction.current = active.current = undefined
      touch.current = undefined
      setCue(previous => previous?.interactionId ? undefined : previous)
    }
  }, [detail, env, phase?.stage, phase?.round, id, revision, count, enabled])

  const gesture = useCallback((kind: Activity, member = 0, mapped = false, hotspot?: string, sessionId?: string,
    part?: PartSignal, afterRelease?: string) => {
    if (kind === 'body') {
      return detail('body', ++serial.current, hotspot, member, part)
    }
    const contact = afterRelease && parts.current.get(afterRelease)
    const paired = kind === 'land' && contact && contact.release && contact.member === member &&
      contact.until > env.now() && interaction.current === afterRelease
    if (!paired && (kind !== 'head' || (!hotspot && !part))) {
      interaction.current = undefined
      touch.current = undefined
    }
    const scene = kind === 'dizzy' ? 'land' : kind === 'head' || kind === 'land' ? kind : feedback[kind].toy ? 'play' : undefined
    // If the event is cooling down, the host keeps the previous
    // presentation. Only clear it when the scheduler actually interrupts.
    if (!scene) setCue(undefined)
    const eventId = newId()
    landing.current = scene === 'land' ? { eventId, mapped } : undefined
    const at = env.now()
    const stage = scene === 'play' ? undefined : kind
    const channel = bus.current
    if (!channel || (part && !env.visible())) return
    if (!scene) {
      channel.postMessage({ type: 'stop' })
      return
    }
    const message = { type: 'gesture', scene, member, eventId, at, expires: at + 3000,
      ...(paired && { afterRelease }),
      ...(scene === 'land' && sessionId && { sessionId }),
      ...(part && { partId: part.partId, gesture: part.gesture }),
      stage, hotspot: kind === 'head' ? hotspot : undefined, mapped: scene === 'land' && mapped }
    // Selecting a menu item closes that menu in the same React commit.
    // Deliver after its unlock and discard if any other lock is still live.
    const send = () => {
      if (part) markPart(eventId,member,at+3000,part)
      if (part?.gesture==='grip' || part?.gesture==='release') {
        touch.current=[{member,eventId}]
        interaction.current=eventId
      }
      if (scene === 'head') touchTrace(eventId)?.('sent')
      channel.postMessage(message)
    }
    if (silent.current && !(part?.gesture === 'prop' && receiving.current)) queueMicrotask(() => {
      if (bus.current === channel && !silent.current && env.visible()) send()
    })
    else {
      send()
      return eventId
    }
  }, [env, detail])
  const painted = useRef<number>(undefined)
  const paint = useCallback((canvas: HTMLCanvasElement) => {
    if (!cue?.confirm || !cue.round || cue.round === painted.current || (cue.partReceipt && cue.textOnly) ||
        (paused.current && !freeToy(cue) && !(cue.partReceipt && cue.partReceipt===cue.interactionId)) ||
        silent.current || !canvas.isConnected || !env.visible() || env.now() >= cue.expires) return
    const frame = getFrame(canvas)
    if (!frame || frame.placeholder || frame.interaction && frame.interaction.selected !== cue.action) return
    // A default pose may be an authored still. This acknowledges its
    // committed caption, never a substitute drawing or generic motion.
    const caption = !!frame.fallback && !cue.partReceipt
    const still = frame.flat?.stillAction
    if (frame.fallback && (!still || still !== normalizeLegacyActionId(cue.action))) return
    if (caption && (cue.stillCaption !== true || !cue.message.trim() || !bubble.current?.isConnected ||
        bubble.current.dataset.lineRound !== String(cue.round) || bubble.current.textContent !== cue.message)) return
    painted.current = cue.round
    bus.current?.postMessage({type:'painted', round:cue.round, action:cue.action, ...(caption && {stillCaption:true})})
  }, [cue, env])
  // Text-only plans leave the physical animation untouched. A committed
  // bubble is their start receipt; no artificial body frame is claimed.
  useLayoutEffect(()=>{
    if (!cue?.confirm || !cue.textOnly || !cue.round || painted.current===cue.round ||
        hardBlocked || !env.visible() || env.now()>=cue.expires) return
    if (cue.partReceipt) {
      // A higher-priority message can take the bubble in this same commit.
      const contact = parts.current.get(cue.partReceipt)
      if (contact?.round !== cue.round || contact.until <= env.now() || !cue.message.trim() ||
          !bubble.current?.isConnected || bubble.current.textContent !== cue.message) return
    }
    painted.current=cue.round
    bus.current?.postMessage({type:'painted',round:cue.round,action:cue.action})
  },[cue,hardBlocked,env])
  return { paint, bubble, cue: hardBlocked || (blocked && !cue?.interactionId && !freeToy(cue)) ? undefined : cue, gesture, detail }
}
