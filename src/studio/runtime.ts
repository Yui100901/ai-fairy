import { useLayoutEffect, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Speech } from '../voice/speech'
import type { TtsConfig } from '../voice/tts'
import { bookId, defaultDialogue, type Behavior, type Library, type Scene, type Studio, type StudioApi } from './model'
import { lineChannel, resolveBehavior, sceneHistory, type Cue, type WindowCue } from './scenes'

export { actionPose, sceneAction } from './scenes'

interface Options {
  api?: StudioApi
  studio: Studio
  presets?: Record<string, Behavior | undefined>
  pets: Profile[]
  open: PetId[]
  speech: Speech
  tts: TtsConfig
  muted: boolean
  busy: boolean
  blocked?: PetId[]
}

type Cues = Partial<Record<PetId, Cue>>
interface Slot {
  key: string
  pet: Profile
  api?: StudioApi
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

function scheduler(report: (cues: Cues) => void) {
  const slots = new Map<PetId, Slot>()
  const summoned = new Set<PetId>()
  const histories = new Map<PetId, { key: string; history: Slot['history'] }>()
  let context: Options

  function publish() {
    const cues: Cues = {}
    for (const { pet, cue } of slots.values()) {
      if (cue) cues[pet.id] = { message: cue.message, action: cue.action }
    }
    report(cues)
  }

  function dismiss(slot: Slot) {
    window.clearTimeout(slot.expiry)
    if (!slot.cue) return
    slot.cue = undefined
    slot.bus?.postMessage({ type: 'clear' })
    publish()
  }

  function stop(slot: Slot) {
    slot.turn++
    window.clearTimeout(slot.idle)
    dismiss(slot)
    context.speech.stopLine(slot.pet.id)
  }

  function dispose(slot: Slot) {
    stop(slot)
    slot.bus?.close()
    slots.delete(slot.pet.id)
  }

  function schedule(slot: Slot) {
    window.clearTimeout(slot.idle)
    if (slot.blocked || !slot.idleMs) return
    slot.idle = window.setTimeout(() => {
      if (context.busy || slot.cue || context.speech.phase !== 'idle' ||
        !slot.history.ready('idle', slot.behavior.event('idle'))) schedule(slot)
      else void show(slot, 'idle')
    }, slot.idleMs)
  }

  async function show(slot: Slot, scene: Scene, member = 0) {
    const rule = slot.behavior.event(scene)
    if (context.busy || document.hidden || slot.blocked || !slot.history.ready(scene, rule)) return
    if (scene === 'idle' && !slot.idleMs) return
    stop(slot)
    schedule(slot)
    const turn = slot.turn
    const started = Date.now()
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
    if (slot.turn !== turn || document.hidden || context.busy || Date.now() - started > 3000) return
    const lines = book && book.id === libraryId ? book.lines : []
    if (!lines.some(line => line.scene === 'idle') && !slot.behavior.event('idle').action) {
      window.clearTimeout(slot.idle)
      slot.idleMs = 0
    }
    const chosen = slot.history.choose(lines, scene, rule)
    if (!chosen) return
    const { line, message, action } = chosen
    const duration = Math.min(12_000, Math.max(3500, [...message].length * 180))
    slot.cue = { message, action, member, expires: Date.now() + duration }
    slot.expiry = window.setTimeout(() => dismiss(slot), duration)
    publish()
    slot.bus?.postMessage({ type: 'show', ...slot.cue })
    if (line && api && libraryId) {
      context.speech.line(pet, libraryId, line, token => api.readAudio(token), slot.cue.expires)
    }
  }

  function connect(slot: Slot) {
    const bus = lineChannel(slot.pet.id, slot.pet.revision)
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
        // Selecting a shortcut or landing ends the menu/drag lock.
        if (slot.blocked) {
          slot.blocked = false
          schedule(slot)
        }
        void show(slot, data.scene, data.member)
      }
    }
    bus.postMessage({ type: 'ready' })
  }

  function configure(next: Options) {
    context = next
    const { api, open, busy, studio, pets, tts, muted, blocked } = next
    const active = new Set(pets.filter(p => p.enabled).map(p => p.id))
    for (const id of summoned) if (!active.has(id) || !open.includes(id)) summoned.delete(id)
    for (const id of histories.keys()) if (!active.has(id)) histories.delete(id)
    for (const [id, slot] of slots) if (!active.has(id)) dispose(slot)
    for (const pet of pets) {
      const { id, revision } = pet
      if (!active.has(id)) continue
      const visible = open.includes(id)
      const summon = visible && !busy && !summoned.has(id)
      if (summon) summoned.add(id)
      const dialogue = pet.dialogue ?? defaultDialogue()
      const libraryId = bookId({ ...pet, dialogue }, studio)
      const preset = pet.packId ? next.presets?.[pet.packId] : undefined
      const key = JSON.stringify([visible, revision, pet.generation, pet.appearance, pet.packId,
        dialogue, libraryId, pet.grant, tts.revision, pet.behavior, preset])
      const old = slots.get(id)
      if ((!libraryId && !pet.behavior && !preset) || muted || blocked?.includes(id) || document.hidden) {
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
        if (visible) connect(slot)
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

  function connectPage() {
    const visibility = () => configure(context)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      for (const slot of slots.values()) dispose(slot)
      summoned.clear()
    }
  }

  function trigger(id: PetId, scene: Scene) {
    const slot = slots.get(id)
    if (slot) void show(slot, scene)
  }
  return { configure, connectPage, trigger }
}

export function useLines(options: Options) {
  const [cues, setCues] = useState<Cues>({})
  const [runtime] = useState(() => scheduler(setCues))
  useLayoutEffect(runtime.connectPage, [runtime])
  useLayoutEffect(() => runtime.configure(options))
  return { cues, trigger: runtime.trigger }
}
