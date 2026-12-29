import { useLayoutEffect, useMemo, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Speech } from '../voice/speech'
import { defaultDialogue, type Behavior, type Library, type Scene } from '../studio/model'
import { resolveBehavior, sceneHistory, type Cue, type WindowCue } from '../studio/scenes'
import { inbox, opportunity, type Opportunity } from './opportunity'
import { useEnvironment, type SceneEnvironment } from './environment'

export interface SceneContent {
  loadBook(id: string): Promise<Library | null>
  readAudio(token: string): Promise<ArrayBuffer>
}

export interface SceneTarget {
  pet: Profile
  open: boolean
  blocked: boolean
  libraryId?: string
  preset?: Behavior
}

export interface Playback {
  api?: SceneContent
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
  blocked: boolean
  bus?: BroadcastChannel
  turn: number
  idle?: number
  expiry?: number
  cue?: WindowCue
}

export function scheduler(env: SceneEnvironment, report: (cues: Cues) => void) {
  const slots = new Map<PetId, Slot>()
  const summoned = new Set<PetId>()
  const histories = new Map<PetId, { key: string; history: Slot['history'] }>()
  const recent = new Map<PetId, ReturnType<typeof inbox>>()
  let serial = 0
  let context: Playback
  let targets: readonly SceneTarget[] = []

  function publish() {
    const cues: Cues = {}
    for (const { pet, cue } of slots.values()) {
      if (cue) cues[pet.id] = { message: cue.message, action: cue.action }
    }
    report(cues)
  }

  function dismiss(slot: Slot) {
    env.cancel(slot.expiry)
    if (!slot.cue) return
    slot.cue = undefined
    slot.bus?.postMessage({ type: 'clear' })
    publish()
  }

  function stop(slot: Slot) {
    slot.turn++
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
    if (slot.blocked || !slot.idleMs) return
    slot.idle = env.delay(() => {
      if (context.busy || slot.cue || context.speech.phase !== 'idle' ||
        !slot.history.ready('idle', slot.behavior.event('idle'), env.now())) schedule(slot)
      else void show(slot, 'idle')
    }, slot.idleMs)
  }

  async function show(slot: Slot, scene: Scene, gesture?: Opportunity) {
    const rule = slot.behavior.event(scene)
    const now = env.now()
    const event = gesture ?? opportunity(scene === 'idle' ? 'clock' : 'house', `pet.${scene}`,
      slot.pet.id, 0, 'local-' + ++serial, now)
    const input = recent.get(slot.pet.id) ?? inbox(slot.pet.id)
    recent.set(slot.pet.id, input)
    if (!input.receive(event, now, !context.muted && env.visible())) return
    // A fresh, authorized gesture releases a local menu or drag lock.
    if (gesture && slot.blocked) {
      slot.blocked = false
      schedule(slot)
    }
    if (context.busy || slot.blocked || !slot.history.ready(scene, rule, now)) return
    if (scene === 'idle' && !slot.idleMs) return
    stop(slot)
    schedule(slot)
    const turn = slot.turn
    const { member } = event
    const { api, libraryId, pet } = slot
    let book: Library | null = null
    if (libraryId && api && !(scene === 'idle' && slot.readFailed)) {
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
    if (slot.turn !== turn || !env.visible() || context.busy || env.now() >= event.expires) return
    const lines = book && book.id === libraryId ? book.lines : []
    if (!lines.some(line => line.scene === 'idle') && !slot.behavior.event('idle').action) {
      env.cancel(slot.idle)
      slot.idleMs = 0
    }
    const chosen = slot.history.choose(lines, scene, rule, env.now(), env.random)
    if (!chosen) return
    const { line, message, action } = chosen
    const duration = Math.min(12_000, Math.max(3500, [...message].length * 180))
    slot.cue = { message, action, member, expires: env.now() + duration }
    slot.expiry = env.delay(() => dismiss(slot), duration)
    publish()
    slot.bus?.postMessage({ type: 'show', ...slot.cue })
    if (line && api && libraryId) {
      context.speech.line(pet, libraryId, line, token => api.readAudio(token), slot.cue.expires)
    }
  }

  function connectWindow(slot: Slot) {
    const bus = env.channel(slot.pet.id, slot.pet.revision)
    if (!bus) return
    slot.bus = bus
    bus.onmessage = ({ data }) => {
      if (slots.get(slot.pet.id) !== slot) return
      if (data?.type === 'state' && typeof data.blocked === 'boolean') {
        if (data.blocked !== slot.blocked) {
          slot.blocked = data.blocked
          if (slot.blocked) stop(slot)
          else schedule(slot)
        }
        // A window can finish loading after show_pet resolves. Replay only
        // the remaining presentation, never the choice or its audio.
        if (!slot.blocked && slot.cue) bus.postMessage({ type: 'show', ...slot.cue })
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
        void show(slot, scene, event)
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
    for (const id of summoned) if (!active.has(id) || !open.has(id)) summoned.delete(id)
    for (const id of histories.keys()) if (!active.has(id)) histories.delete(id)
    for (const id of recent.keys()) if (!active.has(id)) recent.delete(id)
    for (const [id, slot] of slots) if (!active.has(id)) dispose(slot)
    for (const { pet, open: visible, blocked, libraryId, preset } of bindings) {
      const { id, revision } = pet
      if (!active.has(id)) continue
      const summon = visible && !busy && !summoned.has(id)
      if (summon) summoned.add(id)
      const dialogue = pet.dialogue ?? defaultDialogue()
      const key = JSON.stringify([visible, revision, pet.generation, pet.appearance, pet.packId,
        dialogue, libraryId, pet.grant, voiceRevision, pet.behavior, preset])
      const old = slots.get(id)
      if ((!libraryId && !pet.behavior && !preset) || muted || blocked || !env.visible()) {
        if (old) dispose(old)
        continue
      }
      let slot = old
      if (!slot || key !== slot.key || api !== slot.api) {
        if (old) dispose(old)
        const source = JSON.stringify([pet.packId, libraryId])
        const prior = histories.get(id)
        const history = prior?.key === source ? prior.history : sceneHistory()
        histories.set(id, { key: source, history })
        const behavior = resolveBehavior(pet.behavior, preset, dialogue.idleSeconds)
        const idle = behavior.event('idle')
        const idleMs = visible && idle.enabled && ((api && libraryId) || idle.action)
          ? behavior.idleSeconds * 1000 : 0
        slot = { key, pet, api, libraryId, history, behavior, idleMs, turn: 0, blocked: false }
        slots.set(id, slot)
        if (visible) connectWindow(slot)
        schedule(slot)
      }
      // Defer the first read through React's strict-mode setup/cleanup cycle.
      if (summon) {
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
  return { configure, connect, trigger }
}

export function useScenes(options: Playback, targets: readonly SceneTarget[]) {
  const env = useEnvironment()
  const [cues, setCues] = useState<Cues>({})
  const runtime = useMemo(() => scheduler(env, setCues), [env])
  useLayoutEffect(runtime.connect, [runtime])
  useLayoutEffect(() => runtime.configure(options, targets))
  return { cues, trigger: runtime.trigger }
}

export function useSingleScene(options: Playback, target: SceneTarget) {
  const { cues, trigger } = useScenes(options, [target])
  return { cue: cues[target.pet.id], trigger: (scene: Scene) => trigger(target.pet.id, scene) }
}
