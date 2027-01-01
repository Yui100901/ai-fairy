import { useLayoutEffect, useMemo, useState } from 'react'
import { getFrame } from '../appearance/frame'
import type { PetId } from '../preview/model'
import { planScene, type IdleRecipe, type PlannedScene } from '../runtime/scenePlan'
import type { Inspection } from '../psychology/inspection'
import type { Profile } from '../profiles/model'
import type { Speech } from '../voice/speech'
import { lineStages, newId, validCondition, type Behavior, type LineStage, type Scene } from '../studio/model'
import { type Cue, type LineSignal, type WindowCue } from '../studio/scenes'
import { inbox, opportunity, type Opportunity } from './opportunity'
import { windowTouch } from './windowTouch'
import { touchTrace, type TouchTrace } from './touchTrace'
import { beatAt, validReference, type ActionRef, type SingleSequence } from './single'
import { useEnvironment, type SceneEnvironment } from './environment'

export interface SceneContent {
  readAudio(token: string): Promise<ArrayBuffer>
}

export interface SceneTarget {
  pet: Profile
  open: boolean
  blocked: boolean
  libraryId?: string
  preset?: Behavior
  mind?: IdleRecipe | null
}

export type Appearance = { id: string; sequence?: SingleSequence }
export interface Occasion {
  reminder?: string
  cast: Appearance[]
  action: string
  message: string
  ornament: WindowCue['ornament']
}
export interface Playback {
  reminders?: boolean
  reminderTargets?: ReadonlyMap<string, readonly PetId[]>
  api?: SceneContent
  lineAction?: (pet: Profile, key: ActionRef) => Promise<SingleSequence | undefined>
  speech: Pick<Speech, 'phase' | 'line' | 'stopLine'>
  voiceRevision: number
  muted: boolean
  // null keeps the window attached while editing, without accepting input.
  inspection?: Inspection | null
  busy: boolean
}

type Cues = Partial<Record<PetId, Cue>>
interface Release extends Pick<Opportunity, 'eventId' | 'member' | 'expires'> {
  ready?: Promise<void>
}
interface Slot {
  key: string
  pet: Profile
  api?: SceneContent
  libraryId?: string
  idleMs: number
  input: 'normal' | 'touch' | 'none'
  mind?: IdleRecipe | null
  blocked: boolean
  hardBlocked?: boolean
  awake?: string
  interaction?: string
  touch?: { accepted: number; release?: Release }
  // Delivery of the prop and retirement of its question can cross windows
  // in either order. Hold one confirmed fact, never renew its deadline.
  prop?: () => void
  phases?: Map<LineStage, number>
  bus?: BroadcastChannel
  turn: number
  idle?: number
  expiry?: number
  cue?: WindowCue
  reminder?: string
  pending?: {
    round: number
    playing: boolean
    start: (stillCaption: boolean) => void
    plan: PlannedScene
    touchDeadline?: number
    trace?: TouchTrace
  }
}

export function scheduler(env: SceneEnvironment, report: (cues: Cues) => void) {
  const slots = new Map<PetId, Slot>()
  const summoned = new Set<PetId>()
  const recent = new Map<PetId, ReturnType<typeof inbox>>()
  let serial = 0
  let context: Playback
  let targets: readonly SceneTarget[] = []
  let foreground = env.visible()
  const allowed = new Map<string, readonly PetId[]>()

  function publish() {
    const cues: Cues = {}
    for (const { pet, cue } of slots.values()) {
      if (cue) {
        const { message, action, sourceId, round } = cue
        const slot=slots.get(pet.id)!
        const cueData:Cue = sourceId ? { message, action, sourceId, round } : { message, action }
        if (!slot.bus && cue.confirm && round) {
          cueData.round=round
          cueData.paint=canvas=>{
            const frame=getFrame(canvas)
            if (canvas.isConnected && frame && !frame.placeholder && !frame.fallback &&
                (!frame.interaction || frame.interaction.selected===action)) painted(slot,round,action)
          }
        }
        cues[pet.id] = cueData
      }
    }
    report(cues)
  }

  function dismiss(slot: Slot, completed = false) {
    if (slot.pending) {
      const {playing, plan} = slot.pending
      const turn=slot.turn
      slot.pending = undefined
      void plan.receipt(playing && completed ? 'completed' : 'cancelled').then(()=>{
        if (completed && slot.turn===turn && slots.get(slot.pet.id)===slot) schedule(slot)
      })
    }
    env.cancel(slot.expiry)
    slot.reminder = undefined
    if (!slot.cue) return
    slot.cue = undefined
    slot.bus?.postMessage({ type: 'clear' })
    publish()
  }

  function stop(slot: Slot) {
    slot.turn++
    slot.prop = undefined
    slot.interaction = undefined
    slot.touch = undefined
    env.cancel(slot.idle)
    dismiss(slot)
    context.speech.stopLine(slot.pet.id)
  }

  function dispose(slot: Slot) {
    stop(slot)
    slot.bus?.close()
    slots.delete(slot.pet.id)
  }

  function schedule(slot: Slot) {
    env.cancel(slot.idle)
    if (context.muted || !env.visible() || slot.blocked || slot.hardBlocked || !slot.idleMs) return
    slot.idle = env.delay(() => {
      if (context.busy || slot.cue || context.speech.phase !== 'idle') schedule(slot)
      else void show(slot, 'idle')
    }, slot.idleMs)
  }

  function observedTouch(slot: Slot, event: Opportunity, signal?: LineSignal) {
    return slot.input === 'touch' && event.source === 'window' && event.phase === 'instant' &&
      ((event.name === 'pet.head' && signal?.stage === 'head') ||
        (event.name === 'pet.interaction' && signal?.stage === 'body'))
  }

  async function show(slot: Slot, scene: Scene, gesture?: Opportunity,
    signal?: LineSignal & { round?: number; mapped?: boolean; sessionId?:string; release?:Release; afterRelease?:string },
    received?: number, trace?: TouchTrace) {
    if (!slot.mind) return trace?.('muted')
    const now = received ?? env.now()
    const event = gesture ?? opportunity(scene === 'idle' ? 'clock' : 'house', `pet.${scene}`,
      slot.pet.id, 0, newId(), now)
    const input = recent.get(slot.pet.id) ?? inbox(slot.pet.id)
    recent.set(slot.pet.id, input)
    const permitted = (!context.muted || observedTouch(slot, event, signal)) && env.visible()
    if (!permitted) return trace?.('muted')
    if (!input.receive(event, now, permitted, trace)) return
    if (slot.hardBlocked || context.busy) return trace?.('busy')
    // A confirmed placement can produce two facts in the same tick. Keep
    // the landing fact (including the lift session), but give its release
    // first choice of the caption. Never wait on a different contact.
    const release = slot.touch?.release
    let preserve = false
    if (scene === 'land' && release && signal?.afterRelease === release.eventId &&
        event.member === release.member && now < release.expires) {
      await release.ready
      if (slot.touch?.release !== release || slot.hardBlocked || context.busy || !env.visible() ||
        env.now() >= event.expires) return
      slot.touch.release = undefined
      preserve = slot.cue?.partReceipt === release.eventId
    }
    // A detail can speak during a physical pose without releasing its lock
    // or starting an ambient action. Multiple canvases share one round.
    const physical = signal?.gesture === 'grip' || signal?.gesture === 'release'
    const specific = physical || signal?.specific
    // Rust may reject a contact even after a different member or hotspot.
    // Keep all outstanding touch reads until a newer plan can be displayed.
    const contact = (signal?.hotspot || signal?.partId) && (signal.stage === 'head' || signal.stage === 'body')
    if (specific && signal.stage && signal.round !== undefined) {
      const phases = slot.phases ??= new Map()
      if (phases.get(signal.stage) === signal.round) return trace?.('duplicate')
      phases.set(signal.stage, signal.round)
      if (signal.stage === 'collision' || (!contact && slot.cue?.sourceId)) stop(slot)
    }
    if (!specific && gesture && slot.blocked) {
      slot.blocked = false
      schedule(slot)
    }
    if (!specific && slot.blocked) return
    if (!specific && scene === 'idle' && !slot.idleMs) return
    if (contact) {
      if (signal?.release) stop(slot)
      slot.touch ??= { accepted: 0 }
      if (signal?.release) slot.touch.release = signal.release
      // A body pose soft-locks the window before the plan can arrive.
      if (specific) slot.interaction ??= event.eventId
    } else if (specific) {
      ++slot.turn
      slot.touch = undefined
      slot.interaction = event.eventId
    } else if (!preserve) {
      stop(slot)
      schedule(slot)
    }
    const turn = slot.turn
    const touch = preserve ? undefined : slot.touch
    const request = touch ? ++serial : 0
    const current = () => (touch ? slot.touch === touch && request > touch.accepted : slot.turn === turn) &&
      env.visible() && !context.busy && !slot.hardBlocked && (specific || !slot.blocked) && env.now() < event.expires
    trace?.('received')
    const plan = await planScene(slot.pet,slot.mind,event,{
      scene,member:event.member,stage:signal?.stage,hotspot:signal?.hotspot,
      ...(signal?.partId && {partId:signal.partId,gesture:signal.gesture}),
      ...(scene === 'idle' && slot.awake && { awake: slot.awake }),
      mapped:signal?.mapped,specific,sessionId:signal?.sessionId,
    },current)
    if (!plan) return trace?.(env.now() >= event.expires ? 'expired' : current() ? 'unselected' : 'cancelled')
    const {ticket}=plan
    const {line,libraryId,action,shortcut,part,member=event.member}=ticket.single ?? {}
    // A receipt belongs to the validated contact. Never convert a rejected
    // rule, a different gesture, or an inline line into a generic book read.
    const inline = part?.inline === true
    if (part && (part.blocked || !signal?.partId || part.partId !== signal.partId ||
      part.gesture !== signal.gesture || inline && (!line || libraryId != null))) {
      void plan.receipt('cancelled')
      return trace?.('cancelled')
    }
    if ((received !== undefined && member !== event.member) ||
        (!specific && slot.awake && (!shortcut || slot.awake[member] !== '1'))) {
      void plan.receipt('cancelled')
      return trace?.('cancelled')
    }
    const {api,pet}=slot
    const message=line?.text ?? ''
    let sequence=plan.sequence
    if (!sequence && action && validReference(action) && context.lineAction) {
      sequence=await context.lineAction(pet,action).catch(()=>undefined)
    }
    // Only an actual landing sequence, including a resolved library action,
    // outranks a selected part response.
    if (!current() || (line && !inline && libraryId!==slot.libraryId) ||
        (!sequence && (preserve || !action || validReference(action)))) {
      void plan.receipt('cancelled')
      return trace?.(env.now() >= event.expires ? 'expired' : 'cancelled')
    }
    // A native proposal is tentative until the floating surface reports a
    // paint. Missing media, a takeover, or a stale receipt never start voice.
    const shown=env.now()
    const proposal={plan,trace,touchDeadline:received === undefined ? undefined : event.expires,start(stillCaption: boolean){
      if (inline && line) context.speech.line(pet,undefined,line,undefined,shown+lineDuration(message),ticket.voice)
      else if (line && api && libraryId) context.speech.line(pet,libraryId,line,
        token=>api.readAudio(token),shown+lineDuration(message),ticket.voice,
        ...(stillCaption ? ['recording-only'] as const : []))
      else ticket.voice?.report?.(sequence?.beats.some(b=>b.message) ? 'voice-script':'voice-no-line')
    }}
    if (touch) {
      touch.accepted = request
      // A rejected later tap must not break the pending landing handoff.
      touch.release = signal?.release
      ++slot.turn
      slot.interaction = specific ? event.eventId : undefined
    }
    if (preserve) stop(slot)
    else if (specific || touch) {
      dismiss(slot)
      context.speech.stopLine(slot.pet.id)
    }
    if (sequence) return playSequence(slot,sequence,member,shown,message,undefined,proposal,
      part && specific ? event.eventId : undefined)
    const duration=shortcut?.durationMs ?? lineDuration(message)
    const round=++serial
    slot.pending={...proposal,round,playing:false}
    slot.cue={message,action:part?.action ?? action!,member,round,confirm:true,expires:shown+duration,
      ...(ticket.single?.stillCaption === true && {stillCaption:true}),
      ...(shortcut && {shortcut:shortcut.id}),
      ...(specific && {interactionId:event.eventId}),
      ...(part && {partReceipt:event.eventId}),
      ...(part?.action && {packBinding:true}),
      ...(specific && !part && {textOnly:true}),
      ...((signal?.mapped || ticket.single?.textOnly) && {textOnly:true}),
      ...(!specific && scene==='land' && gesture && {landingEventId:gesture.eventId})}
    expireCue(slot, shown + duration, () => { dismiss(slot, true); schedule(slot) })
    publish()
    trace?.('shown')
    slot.bus?.postMessage({type:'show',...slot.cue})
  }

  function lineDuration(message: string) {
    return Math.min(12_000, Math.max(3500, [...message].length * 180))
  }

  // The house owns a single absolute clock, including long holds. The window
  // receives only the current beat and never selects another line or voice.
  function playSequence(slot: Slot, sequence: SingleSequence, member: number, start: number, message: string, ornament?: WindowCue['ornament'],
    proposal?: Omit<NonNullable<Slot['pending']>, 'round' | 'playing'>, interactionId?:string) {
    const turn = slot.turn
    const round = ++serial
    if (proposal) slot.pending = {...proposal, round, playing:false}
    const textDuration = message ? lineDuration(message) : 0
    function present() {
      if (turn !== slot.turn) return
      const now = env.now()
      const elapsed = now - start
      const beat = beatAt(sequence, elapsed)
      const hasLine = elapsed < textDuration
      const interrupted = (!slot.reminder && !env.visible()) || (slot.blocked && !interactionId) || slot.hardBlocked || context.busy
      if (interrupted || (!beat && !hasLine)) {
        dismiss(slot,!interrupted)
        if (proposal) schedule(slot)
        return
      }
      const next = Math.min(beat?.next ?? Infinity, hasLine ? textDuration : Infinity, elapsed + 12_000)
      const cue: WindowCue = { ...(ornament && { ornament }), member, action: beat?.action ?? 'core:idle', message: beat?.message ?? (hasLine ? message : ''),
        sourceId: sequence.sourceId, prop: beat?.prop, round, expires: start + next,
        ...(interactionId && {interactionId,...(beat ? {partReceipt:interactionId} : {textOnly:true})}),
        ...(proposal && beat && {confirm:true}) }
      slot.cue = cue
      expireCue(slot, start + next, present)
      publish()
      proposal?.trace?.('shown')
      slot.bus?.postMessage({ type: 'show', ...cue })
    }
    present()
  }

  // Share the existing cue timer. An unpainted touch cannot survive its
  // input deadline, but a confirmed caption keeps its normal reading time.
  function expireCue(slot: Slot, end: number, finish: () => void) {
    const pending = slot.pending
    const deadline = !pending?.playing ? pending?.touchDeadline : undefined
    const at = Math.min(end, deadline ?? end)
    slot.expiry = env.delay(() => {
      if (slot.pending !== pending) return
      if (pending && !pending.playing && deadline !== undefined && env.now() >= deadline) {
        pending.trace?.('expired')
        dismiss(slot)
        schedule(slot)
      } else if (at < end) expireCue(slot, end, finish)
      else finish()
    }, Math.max(0, at - env.now()))
  }

  function painted(slot:Slot,round:number,action:string,stillCaption=false) {
    const pending = slot.pending
    if (!pending || !slot.cue || pending.playing || pending.round !== round || action !== slot.cue.action ||
        slot.cue.round !== pending.round || slot.cue.expires <= env.now() || !env.visible() ||
        (slot.blocked && !slot.interaction) || slot.hardBlocked || context.busy) return
    if (pending.touchDeadline !== undefined && env.now() >= pending.touchDeadline) {
      pending.trace?.('expired')
      dismiss(slot)
      schedule(slot)
      return
    }
    pending.trace?.('painted')
    pending.playing = true
    void pending.plan.receipt('playing').then(ok => {
      if (slot.pending !== pending) return
      if (!ok) { stop(slot); schedule(slot); return }
      pending.start(stillCaption)
    })
  }

  function connectWindow(slot: Slot) {
    const bus = env.channel(slot.pet.id, slot.pet.revision)
    if (!bus) return
    slot.bus = bus
    bus.onmessage = ({ data }) => {
      if (slots.get(slot.pet.id) !== slot) return
      if (data?.type === 'painted') {
        // The window reports what was drawn. Only the original native
        // plan can make a caption eligible in place of a motion frame.
        if (data.stillCaption !== undefined && (data.stillCaption !== true || !slot.cue?.stillCaption)) return
        painted(slot,data.round,data.action,data.stillCaption === true)
      } else if (data?.type === 'state' && typeof data.blocked === 'boolean') {
        const hardBlocked = data.hardBlocked === true
        const group = slot.pet.group
        const awake = slot.mind && group?.mode === 'free' && typeof data.awake === 'string' &&
          data.awake.length === group.copies.length + 1 && /^[01]+$/.test(data.awake) ? data.awake : undefined
        const blocked = data.blocked && !awake?.includes('1')
        if (blocked !== slot.blocked || hardBlocked !== slot.hardBlocked || awake !== slot.awake) {
          slot.blocked = blocked
          slot.awake = awake
          slot.hardBlocked = hardBlocked
          if (hardBlocked || (slot.blocked && !slot.interaction) ||
              (awake && slot.cue && (!slot.cue.shortcut || awake[slot.cue.member] !== '1'))) stop(slot)
          else schedule(slot)
        }
        // A window can finish loading after show_pet resolves. Replay only
        // the remaining presentation, never the choice or its audio.
        if (!slot.blocked && !slot.hardBlocked && slot.cue) bus.postMessage({ type: 'show', ...slot.cue })
        if (!slot.blocked && !slot.hardBlocked && slot.prop) {
          const pending=slot.prop
          slot.prop=undefined
          pending()
        }
      } else if (data?.type === 'retire' && slot.interaction && data.eventId === slot.interaction) {
        stop(slot)
        schedule(slot)
      } else if ((data?.type === 'gesture' && data.scene === 'head') ||
          (data?.type === 'interaction' && data.stage === 'body')) {
        const received = env.now()
        const tap = windowTouch(slot.pet, data, received)
        const trace = touchTrace(data.eventId, data.at, received)
        if (typeof tap === 'string') return trace?.(tap)
        if (slot.hardBlocked && tap.signal.gesture==='prop' && !context.busy && !context.muted && env.visible()) {
          slot.prop=()=>{
            if (env.now()>=tap.event.expires) return trace?.('expired')
            void show(slot,tap.scene,tap.event,tap.signal,received,trace)
          }
          return
        }
        if (tap.signal.gesture === 'release') {
          const { eventId, member, expires } = tap.event
          const release:Release = { eventId, member, expires }
          release.ready = show(slot, tap.scene, tap.event, { ...tap.signal, release }, received, trace)
          void release.ready.then(() => {
            if (slot.touch?.release === release && slot.cue?.partReceipt !== release.eventId) {
              bus.postMessage({ type:'release-declined', eventId:release.eventId, member:release.member })
            }
          })
        } else void show(slot, tap.scene, tap.event, tap.signal, received, trace)
      } else if (data?.type === 'interaction' && typeof data.stage === 'string' && Object.hasOwn(lineStages, data.stage) &&
        Number.isSafeInteger(data.round) && data.round >= 0 && Number.isSafeInteger(data.at) && Number.isSafeInteger(data.expires)) {
        const stage = data.stage as LineStage
        const scene = lineStages[stage][0]
        if (!validCondition(scene, data)) return
        const event = opportunity('window', 'pet.interaction', slot.pet.id, data.member, data.eventId, data.at, data.expires)
        void show(slot, scene, event, { stage, hotspot: data.hotspot, round: data.round, specific: true })
      } else if (data?.type === 'stop') {
        stop(slot)
        schedule(slot)
      } else if (data?.type === 'gesture' && ['play', 'land'].includes(data.scene) &&
        Number.isSafeInteger(data.at) && Number.isSafeInteger(data.expires) &&
        Number.isSafeInteger(data.member) && data.member >= 0 && data.member < 64) {
        // The bus is bound to one revision. Ignore supplied identities,
        // permissions and payloads, including any line or audio token.
        const scene = data.scene as Scene
        const event = opportunity('window', `pet.${scene}`, slot.pet.id, data.member,
          data.eventId, data.at, data.expires)
        if (!validCondition(scene, data) || (data.stage && !['head', 'land', 'dizzy'].includes(data.stage))) return
        void show(slot, scene, event, { stage: data.stage, hotspot: data.hotspot, mapped: scene === 'land' && data.mapped === true,
          afterRelease: scene === 'land' && typeof data.afterRelease==='string' ? data.afterRelease : undefined,
          sessionId: scene === 'land' && typeof data.sessionId==='string' ? data.sessionId : undefined })
      }
    }
    bus.postMessage({ type: 'ready' })
  }

  function configure(next: Playback, bindings: readonly SceneTarget[]) {
    // Retire outstanding reads on the transition, even before a cue exists.
    const becameBusy = next.busy && !context?.busy
    context = next
    targets = bindings
    const { api, busy, muted, voiceRevision } = next
    const active = new Set(bindings.filter(t => t.pet.enabled).map(t => t.pet.id))
    // The page can inspect one original. Every open window keeps its own
    // input identity, current recipe and blocks, including the other pets.
    const page = next.inspection
    const observing = page && bindings.some(({ pet, mind }) => pet.enabled &&
      pet.id === page.id && pet.revision === page.visualRevision && mind?.revision === page.revision)
    const input = !muted ? 'normal' : observing ? 'touch' : 'none'
    const open = new Set(bindings.filter(t => t.open).map(t => t.pet.id))
    const wasVisible = foreground
    foreground = env.visible()
    // The house alone supplies this allowlist. A paired occasion requires
    // both live actors. Keep the window bus, never a voice or idle timer.
    allowed.clear()
    const listening = new Set<PetId>()
    if (next.reminderTargets && !muted && !busy) {
      const ready = new Set(bindings.filter(t => t.pet.enabled && t.open && !t.blocked).map(t => t.pet.id))
      for (const [key, ids] of next.reminderTargets) {
        if (!ids.every(id => ready.has(id))) continue
        allowed.set(key, ids)
        ids.forEach(id => listening.add(id))
      }
    }
    for (const id of summoned) if (!active.has(id) || !open.has(id)) summoned.delete(id)
    for (const id of recent.keys()) if (!active.has(id)) recent.delete(id)
    for (const [id, slot] of slots) if (!active.has(id)) dispose(slot)
    for (const { pet, open: visible, blocked, libraryId, preset, mind } of bindings) {
      const { id, revision } = pet
      if (!active.has(id)) continue
      const summon = visible && !busy && !summoned.has(id)
      if (summon && mind) summoned.add(id)
      const key = JSON.stringify([visible, revision, pet.generation, pet.appearance, pet.packId,
        pet.dialogue, libraryId, pet.grant, voiceRevision, pet.behavior, preset, mind?.revision, mind?.idleMs, mind?.catalogRevision, pet.group])
      const old = slots.get(id)
      const attached = page !== undefined && visible && !!mind
      if ((!next.reminders && !mind) ||
          (muted && !attached) || blocked || (!foreground && !listening.has(id))) {
        if (old) dispose(old)
        continue
      }
      let slot = old
      if (!slot || key !== slot.key || api !== slot.api) {
        if (old) dispose(old)
        slot = {key,pet,api,libraryId,input,idleMs:visible ? mind?.idleMs ?? 0 : 0,turn:0,blocked:false,mind}
        slots.set(id, slot)
        if (visible) connectWindow(slot)
        schedule(slot)
      } else if (slot.input !== input || becameBusy) {
        slot.input = input
        // Closing a live view need not interrupt an already accepted gesture.
        if (input !== 'normal' || becameBusy) stop(slot)
        schedule(slot)
      } else if (slot.reminder && !allowed.has(slot.reminder)) {
        stop(slot)
        schedule(slot)
      } else if (foreground !== wasVisible) {
        if (foreground) schedule(slot)
        else if (slot.reminder) env.cancel(slot.idle)
        else stop(slot)
      }
      // Defer the first read through React's strict-mode setup/cleanup cycle.
      if (summon && mind && foreground && !muted) {
        const target = slot
        queueMicrotask(() => {
          if (slots.get(id) === target && !target.turn && !target.touch && !target.prop) void show(target, 'summon')
        })
      }
    }
  }

  function connect() {
    const unwatch = env.watch(() => { if (context) configure(context, targets) })
    return () => {
      unwatch()
      for (const slot of slots.values()) dispose(slot)
      summoned.clear()
      recent.clear()
      targets = []
    }
  }

  function trigger(id: PetId, scene: Scene) {
    const slot = slots.get(id)
    if (slot) void show(slot, scene)
  }
  // Recheck presentation slots after the native transaction. The host
  // alone accepts a calendar ticket and records its occurrence.
  function celebrate({ cast, action, message, ornament, reminder }: Occasion, claim: () => boolean | Promise<boolean>) {
    function available() {
      if (!context.reminders || context.busy || context.muted || context.speech.phase !== 'idle') return false
      if (context.reminderTargets) {
        const ids = reminder && allowed.get(reminder)
        if (!ids || ids.length !== cast.length || !ids.every((id, i) => cast[i]?.id === id)) return false
      } else if (!env.visible()) return false
      return cast.length > 0 && cast.every(({ id }) => {
        const slot = slots.get(id)
        return slot?.bus && !slot.blocked && !slot.hardBlocked && !slot.cue
      })
    }
    if (!available()) return false
    const actors = cast.map(({ id }) => slots.get(id))
    function show(accepted: boolean) {
      if (!accepted || !available() || actors.some((actor, i) => actor !== slots.get(cast[i]!.id))) return false
      const start = env.now()
      cast.forEach(({ sequence }, index) => {
        const slot = actors[index]!
        slot.reminder = context.reminderTargets ? reminder : undefined
        slot.interaction = undefined
        slot.touch = undefined
        slot.turn++
        schedule(slot)
        if (sequence) return playSequence(slot, sequence, 0, start, message, ornament)
        const duration = lineDuration(message)
        slot.cue = { member: 0, action, message, ornament, expires: start + duration }
        slot.expiry = env.delay(() => dismiss(slot), duration)
        slot.bus?.postMessage({ type: 'show', ...slot.cue })
      })
      publish()
      return true
    }
    const accepted = claim()
    return typeof accepted === 'boolean' ? show(accepted) : accepted.then(show)
  }
  return { configure, connect, trigger, celebrate }
}

export function useScenes(options: Playback, targets: readonly SceneTarget[]) {
  const env = useEnvironment()
  const [cues, setCues] = useState<Cues>({})
  const runtime = useMemo(() => scheduler(env, setCues), [env])
  useLayoutEffect(runtime.connect, [runtime])
  useLayoutEffect(() => runtime.configure(options, targets))
  return { cues, celebrate: runtime.celebrate, trigger: runtime.trigger }
}

export function useSingleScene(options: Playback, target: SceneTarget) {
  const { cues, trigger, celebrate } = useScenes(options, [target])
  return { celebrate, cue: cues[target.pet.id], trigger: (scene: Scene) => trigger(target.pet.id, scene) }
}
