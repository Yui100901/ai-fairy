import { useLayoutEffect, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Speech } from '../voice/speech'
import type { TtsConfig } from '../voice/tts'
import { bookId, defaultDialogue, type Library, type Scene, type Studio, type StudioApi } from './model'
import { lineChannel, linePicker, sceneAction, type Cue, type WindowCue } from './scenes'

export { actionPose, sceneAction } from './scenes'

interface Options {
  api?: StudioApi
  studio: Studio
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
  api: StudioApi
  libraryId: string
  book?: Promise<Library | null>
  idleMs: number
  pick: ReturnType<typeof linePicker>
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
  const histories = new Map<string, Slot['pick']>()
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
      if (context.busy || slot.cue || context.speech.phase !== 'idle') schedule(slot)
      else void show(slot, 'idle')
    }, slot.idleMs)
  }

  async function show(slot: Slot, scene: Scene, member = 0) {
    if (context.busy || document.hidden || slot.blocked) return
    stop(slot)
    schedule(slot)
    const turn = slot.turn
    const started = Date.now()
    const { api, libraryId, pet } = slot
    let book: Library | null
    try {
      slot.book ??= api.loadBook(libraryId)
      book = await slot.book
    } catch {
      // A missing library leaves the built-in interaction intact. Let an
      // explicit future gesture retry without repeatedly polling a bad file.
      slot.book = undefined
      if (slot.turn === turn) window.clearTimeout(slot.idle)
      return
    }
    if (slot.turn !== turn || document.hidden || context.busy || Date.now() - started > 3000) return
    if (book?.id !== libraryId || !book.lines.some(line => line.scene === 'idle')) {
      window.clearTimeout(slot.idle)
      slot.idleMs = 0
    }
    if (book?.id !== libraryId) return
    const line = slot.pick(book.lines, scene)
    if (!line) return
    const duration = Math.min(12_000, Math.max(3500, [...line.text].length * 180))
    slot.cue = { message: line.text, action: line.action ?? sceneAction[scene], member, expires: Date.now() + duration }
    slot.expiry = window.setTimeout(() => dismiss(slot), duration)
    publish()
    slot.bus?.postMessage({ type: 'show', ...slot.cue })
    context.speech.line(pet, libraryId, line, token => api.readAudio(token), slot.cue.expires)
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
        slot.blocked = false
        void show(slot, data.scene, data.member)
      }
    }
    bus.postMessage({ type: 'ready' })
  }

  function configure(next: Options) {
    context = next
    const { api, open, busy, studio, pets, tts, muted, blocked } = next
    for (const id of summoned) if (!open.includes(id)) summoned.delete(id)
    for (const [id, slot] of slots) if (!pets.some(p => p.id === id)) dispose(slot)
    for (const pet of pets) {
      const { id, revision } = pet
      const visible = open.includes(id)
      const summon = visible && !busy && !summoned.has(id)
      if (summon) summoned.add(id)
      const dialogue = pet.dialogue ?? defaultDialogue()
      const libraryId = bookId({ ...pet, dialogue }, studio)
      const key = JSON.stringify([visible, revision, pet.generation, pet.appearance, pet.packId,
        dialogue, libraryId, pet.grant, tts.revision])
      const old = slots.get(id)
      if (!api || !libraryId || muted || blocked?.includes(id) || document.hidden) {
        if (old) dispose(old)
        continue
      }
      let slot = old
      if (!slot || key !== slot.key || api !== slot.api) {
        if (old) dispose(old)
        const history = id + '/' + libraryId
        const pick = histories.get(history) ?? linePicker()
        histories.set(history, pick)
        slot = { key, pet, api, libraryId, pick, idleMs: visible ? dialogue.idleSeconds * 1000 : 0,
          turn: 0, blocked: false }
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
