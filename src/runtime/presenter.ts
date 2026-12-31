import { useLayoutEffect, useMemo, useState } from 'react'
import type { NativePlan, NativeScene } from './nativeScene'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Speech } from '../voice/speech'
import { defaultDialogue, lineStages, newId, validCondition, type Behavior, type Library, type Line, type LineStage, type Scene } from '../studio/model'
import { resolveBehavior, sceneHistory, type Cue, type LineSignal, type WindowCue } from '../studio/scenes'
import { inbox, opportunity, ruleHistory, type Opportunity } from './opportunity'
import { forScene, idleInterval, selectRule, type RuntimeRules } from './rules'
import { beatAt, validReference, type ActionRef, type SingleSequence } from './single'
import { useEnvironment, type SceneEnvironment } from './environment'

export interface SceneContent {
  loadBook?(id: string): Promise<Library | null>
  readAudio(token: string): Promise<ArrayBuffer>
}

export interface SceneTarget {
  pet: Profile
  open: boolean
  blocked: boolean
  libraryId?: string
  preset?: Behavior
  mind?: NativeScene | null
  rules?: RuntimeRules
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
  busy: boolean
}

type Cues = Partial<Record<PetId, Cue>>
interface Slot {
  key: string
  pet: Profile
  api?: SceneContent
  libraryId?: string
  book?: Promise<Library | null>
  readFailed?: boolean
  idleMs: number
  behavior: ReturnType<typeof resolveBehavior>
  history: ReturnType<typeof sceneHistory>
  ruleHistory: ReturnType<typeof ruleHistory>
  mind?: NativeScene | null
  rules?: RuntimeRules
  since: number
  blocked: boolean
  hardBlocked?: boolean
  awake?: string
  interaction?: string
  touch?: { hotspot: string; at: number }
  phases?: Map<LineStage, number>
  bus?: BroadcastChannel
  turn: number
  idle?: number
  expiry?: number
  cue?: WindowCue
  reminder?: string
  pending?: { round: number; playing: boolean; start: () => void; plan: NativePlan }
}

export function scheduler(env: SceneEnvironment, report: (cues: Cues) => void) {
  const slots = new Map<PetId, Slot>()
  const summoned = new Set<PetId>()
  const histories = new Map<PetId, { key: string; history: Slot['history']; rules: Slot['ruleHistory'] }>()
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
        cues[pet.id] = sourceId ? { message, action, sourceId, round } : { message, action }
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
    slot.interaction = undefined
    env.cancel(slot.idle)
    slot.since = env.now()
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
    if (!env.visible() || slot.blocked || slot.hardBlocked || !slot.idleMs) return
    slot.idle = env.delay(() => {
      if (context.busy || slot.cue || context.speech.phase !== 'idle' ||
        (!slot.mind && !slot.history.ready('idle', slot.behavior.event('idle'), env.now()))) schedule(slot)
      else void show(slot, 'idle')
    }, slot.idleMs)
  }

  async function show(slot: Slot, scene: Scene, gesture?: Opportunity,
    signal?: LineSignal & { round?: number; mapped?: boolean }) {
    if (slot.mind === null) return
    const rule = slot.behavior.event(scene)
    const now = env.now()
    const event = gesture ?? opportunity(scene === 'idle' ? 'clock' : 'house', `pet.${scene}`,
      slot.pet.id, 0, slot.mind ? newId() : 'local-' + ++serial, now)
    const input = recent.get(slot.pet.id) ?? inbox(slot.pet.id)
    recent.set(slot.pet.id, input)
    if (!input.receive(event, now, !context.muted && env.visible())) return
    if (slot.hardBlocked || context.busy) return
    // A detail can speak during a physical pose without releasing its lock
    // or starting an ambient action. Multiple canvases share one round.
    const specific = signal?.specific
    if (!slot.mind && signal?.hotspot && (signal.stage === 'head' || signal.stage === 'body')) {
      if (slot.touch?.hotspot === signal.hotspot && now - slot.touch.at < 650) return
      slot.touch = { hotspot: signal.hotspot, at: now }
    }
    if (specific && signal.stage && signal.round !== undefined) {
      const phases = slot.phases ??= new Map()
      if (phases.get(signal.stage) === signal.round) return
      phases.set(signal.stage, signal.round)
      if (signal.stage === 'collision' || slot.cue?.sourceId) stop(slot)
    }
    if (!specific && gesture && slot.blocked) {
      slot.blocked = false
      schedule(slot)
    }
    if ((!specific && slot.blocked) || (!slot.mind && !slot.history.ready(scene, rule, now))) return
    if (!specific && scene === 'idle' && !slot.idleMs) return
    const elapsedMs = now - slot.since
    const since = slot.since
    if (specific) {
      ++slot.turn
      slot.interaction = event.eventId
    } else {
      stop(slot)
      if (scene === 'idle') slot.since = since
      schedule(slot)
    }
    const turn = slot.turn
    const current = () => slot.turn === turn && env.visible() && !context.busy && !slot.hardBlocked &&
      (specific || !slot.blocked) && env.now() < event.expires
    if (slot.mind) {
      const plan = await slot.mind.plan(event, {scene, member:event.member, stage:signal?.stage,
        ...(scene === 'idle' && slot.awake && { awake: slot.awake }),
        hotspot:signal?.hotspot, mapped:signal?.mapped, specific}, current)
      if (!plan) return
      const single = plan.ticket.single
      if (!specific && slot.awake && (!single?.shortcut || slot.awake[single.member ?? event.member] !== '1')) {
        void plan.receipt('cancelled')
        return
      }
      const { line, libraryId, action, member = event.member } = plan.ticket.single ?? {}
      let sequence = plan.sequence
      if (!sequence && action && validReference(action) && context.lineAction) {
        sequence = await context.lineAction(slot.pet, action).catch(() => undefined)
      }
      if (!current() || (line && libraryId !== slot.libraryId) || (!sequence && (!action || validReference(action)))) {
        void plan.receipt('cancelled')
        return
      }
      return present(slot, member, sequence, action ?? 'idle', line, line?.text ?? '', env.now(),
        specific ? event.eventId : undefined, signal?.mapped, scene === 'land' ? gesture?.eventId : undefined, plan)
    }
    const rules = slot.rules
    const configured = specific || signal?.mapped ? [] : forScene(rules, scene)
    const selection = rules && configured.length ? await selectRule(rules, slot.ruleHistory, event, {
      elapsedMs, alone: targets.filter(t => t.open && t.pet.enabled).length <= 1,
    }, env, current) : undefined
    if (!current() || (configured.length && !selection)) return
    let sequence = selection?.target
    const scriptedText = sequence?.beats.some(b => b.message)
    const { member } = event
    const { api, libraryId, pet } = slot
    let book: Library | null = null
    if (!scriptedText && libraryId && api?.loadBook && !(!specific && scene === 'idle' && slot.readFailed)) {
      try {
        slot.book ??= api.loadBook(libraryId)
        book = await slot.book
        slot.readFailed = false
      } catch {
        // Explicit gestures can retry a failed read. Never poll a broken file
        // on idle, and keep local action overrides available without a book.
        slot.book = undefined
        slot.readFailed = true
      }
    }
    if (!current()) return
    const lines = book && book.id === libraryId ? book.lines : []
    if (!scriptedText && !forScene(rules, 'idle').length && !lines.some(line => line.scene === 'idle' && !line.stage) &&
        !slot.behavior.event('idle').action) {
      env.cancel(slot.idle)
      slot.idleMs = 0
    }
    const pending = slot.history.prepare(lines, scene, sequence ? { ...rule, action: sequence.actionId } : rule, env.now(), env.random, signal)
    if (!pending) return
    const key = pending.choice.line?.action
    if (!specific && !signal?.mapped && !sequence && !rule.action && context.lineAction && key && validReference(key)) {
      sequence = await context.lineAction(pet, key).catch(() => undefined)
      if (!current()) return
    }
    const shown = env.now()
    if (selection && !selection.commit(shown)) return
    const chosen = pending.commit(shown)
    if (!chosen) return
    const { line, message, action } = chosen
    present(slot, member, sequence, action, line, message, shown,
      specific ? event.eventId : undefined, signal?.mapped, scene === 'land' ? gesture?.eventId : undefined)
  }

  function present(slot: Slot, member: number, sequence: SingleSequence | undefined, action: string,
    line: Line | undefined, message: string, shown: number, interactionId?: string, mapped?: boolean,
    landingEventId?: string, plan?: NativePlan) {
    const { api, pet, libraryId } = slot
    const start = () => {
      if (line && api && libraryId) {
        context.speech.line(pet, libraryId, line, token => api.readAudio(token), shown + lineDuration(message))
      }
    }
    if (sequence) {
      playSequence(slot, sequence, member, shown, message, undefined, plan && { plan, start })
      if (!plan) start()
      return
    }
    if (interactionId) {
      dismiss(slot)
      context.speech.stopLine(slot.pet.id)
      schedule(slot)
    }
    const shortcut = plan?.ticket.single?.shortcut
    const duration = shortcut?.durationMs ?? lineDuration(message)
    const round = plan ? ++serial : undefined
    if (plan && round) slot.pending = { plan, start, round, playing: false }
    slot.cue = { message, action: interactionId || mapped ? 'idle' : action, member, expires: shown + duration,
      ...(shortcut && { shortcut: shortcut.id }),
      ...(round && { round, confirm: true }),
      ...(interactionId && { interactionId, textOnly: true }),
      ...(mapped && { textOnly: true }),
      ...(!interactionId && landingEventId && { landingEventId }) }
    slot.expiry = env.delay(() => { dismiss(slot, true); if (plan) schedule(slot) }, duration)
    publish()
    slot.bus?.postMessage({ type: 'show', ...slot.cue })
    if (!plan) start()
  }

  function lineDuration(message: string) {
    return Math.min(12_000, Math.max(3500, [...message].length * 180))
  }

  // The house owns a single absolute clock, including long holds. The window
  // receives only the current beat and never selects another line or voice.
  function playSequence(slot: Slot, sequence: SingleSequence, member: number, start: number, message: string, ornament?: WindowCue['ornament'],
    proposal?: Pick<NonNullable<Slot['pending']>, 'plan' | 'start'>) {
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
      const interrupted = (!slot.reminder && !env.visible()) || slot.blocked || slot.hardBlocked || context.busy
      if (interrupted || (!beat && !hasLine)) {
        dismiss(slot,!interrupted)
        if (proposal) schedule(slot)
        return
      }
      const next = Math.min(beat?.next ?? Infinity, hasLine ? textDuration : Infinity, elapsed + 12_000)
      const cue: WindowCue = { ...(ornament && { ornament }), member, action: beat?.action ?? 'core:idle', message: beat?.message ?? (hasLine ? message : ''),
        sourceId: sequence.sourceId, prop: beat?.prop, round, expires: start + next,
        ...(proposal && beat && {confirm:true}) }
      slot.cue = cue
      slot.expiry = env.delay(present, next - elapsed)
      publish()
      slot.bus?.postMessage({ type: 'show', ...cue })
    }
    present()
  }

  function painted(slot:Slot,round:number,action:string) {
    const pending = slot.pending
    if (!pending || !slot.cue || pending.playing || pending.round !== round || action !== slot.cue.action ||
        slot.cue.round !== pending.round || slot.cue.expires <= env.now() || !env.visible() ||
        (slot.blocked && !slot.interaction) || slot.hardBlocked || context.busy) return
    pending.playing = true
    void pending.plan.receipt('playing').then(ok => {
      if (slot.pending !== pending) return
      if (!ok) { stop(slot); schedule(slot); return }
      pending.start()
    })
  }

  function connectWindow(slot: Slot) {
    const bus = env.channel(slot.pet.id, slot.pet.revision)
    if (!bus) return
    slot.bus = bus
    bus.onmessage = ({ data }) => {
      if (slots.get(slot.pet.id) !== slot) return
      if (data?.type === 'painted') {
        painted(slot, data.round, data.action)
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
      } else if (data?.type === 'retire' && slot.interaction && data.eventId === slot.interaction) {
        stop(slot)
        schedule(slot)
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
      } else if (data?.type === 'gesture' && ['head', 'play', 'land'].includes(data.scene) &&
        Number.isSafeInteger(data.member) && data.member >= 0 && data.member < 64) {
        // The bus is bound to one revision. Ignore supplied identities,
        // permissions and payloads, including any line or audio token.
        const scene = data.scene as Scene
        const event = opportunity('window', `pet.${scene}`, slot.pet.id, data.member,
          data.eventId, data.at ?? env.now(), data.expires)
        if (!validCondition(scene, data) || (data.stage && !['head', 'land', 'dizzy'].includes(data.stage))) return
        void show(slot, scene, event, { stage: data.stage, hotspot: data.hotspot, mapped: scene === 'land' && data.mapped === true })
      }
    }
    bus.postMessage({ type: 'ready' })
  }

  function configure(next: Playback, bindings: readonly SceneTarget[]) {
    context = next
    targets = bindings
    const { api, busy, muted, voiceRevision } = next
    const active = new Set(bindings.filter(t => t.pet.enabled).map(t => t.pet.id))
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
    for (const id of histories.keys()) if (!active.has(id)) histories.delete(id)
    for (const id of recent.keys()) if (!active.has(id)) recent.delete(id)
    for (const [id, slot] of slots) if (!active.has(id)) dispose(slot)
    for (const { pet, open: visible, blocked, libraryId, preset, rules, mind } of bindings) {
      const { id, revision } = pet
      if (!active.has(id)) continue
      const summon = visible && mind !== null && !busy && !summoned.has(id)
      if (summon) summoned.add(id)
      const dialogue = pet.dialogue ?? defaultDialogue()
      const key = JSON.stringify([visible, revision, pet.generation, pet.appearance, pet.packId,
        dialogue, libraryId, pet.grant, voiceRevision, pet.behavior, preset, rules?.revision, rules?.candidates, mind?.revision, mind?.catalogRevision, mind?.idleMs, mind === null])
      const old = slots.get(id)
      if ((!next.reminders && !mind && !libraryId && !pet.behavior && !preset && !rules?.candidates.length) ||
          muted || blocked || (!foreground && !listening.has(id))) {
        if (old) dispose(old)
        continue
      }
      let slot = old
      if (!slot || key !== slot.key || api !== slot.api) {
        if (old) dispose(old)
        const source = JSON.stringify([pet.packId ?? pet.appearance, libraryId])
        const prior = histories.get(id)
        const history = prior?.key === source ? prior.history : sceneHistory()
        const decisions = prior?.key === source ? prior.rules : ruleHistory()
        histories.set(id, { key: source, history, rules: decisions })
        const behavior = resolveBehavior(pet.behavior, preset, dialogue.idleSeconds)
        const idle = behavior.event('idle')
        const idleMs = mind !== undefined ? (visible ? mind?.idleMs ?? 0 : 0) : visible && idle.enabled
          ? idleInterval(behavior.idleSeconds, !!((api && libraryId) || idle.action), rules) : 0
        slot = { key, pet, api, libraryId, mind, history, behavior, idleMs, turn: 0, blocked: false,
          since: env.now(), rules, ruleHistory: decisions }
        slots.set(id, slot)
        if (visible) connectWindow(slot)
        schedule(slot)
      } else if (busy && (slot.cue || slot.interaction || slot.mind)) {
        stop(slot)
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
      if (summon && foreground) {
        const target = slot
        queueMicrotask(() => {
          if (slots.get(id) === target && !target.turn) void show(target, 'summon')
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
      histories.clear()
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
        slot.turn++
        slot.since = start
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
