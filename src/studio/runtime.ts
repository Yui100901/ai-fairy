import { useEffect, useState } from 'react'
import type { PetId } from '../preview/model'
import { useHouseMinds } from '../psychology/useMind'
import type { Profile, Snapshot } from '../profiles/model'
import type { Speech } from '../voice/speech'
import type { TtsConfig } from '../voice/tts'
import { bookId, defaultDialogue, type Behavior, type Studio, type StudioApi } from './model'
import { useScenes } from '../runtime/presenter'
import { usePublishedRules } from '../runtime/rules'
import { resolveLineAction } from './lineActions'

export { actionPose, sceneAction } from './scenes'

interface Options {
  psychology?: boolean
  reminders?: boolean | ReadonlyMap<string, readonly PetId[]>
  api?: StudioApi
  listRules?: typeof import('../appearance/catalog').listRules
  studio: Studio
  presets?: Record<string, Behavior | undefined>
  pets: Profile[]
  groups?: Snapshot['groups']
  open: PetId[]
  speech: Speech
  tts: TtsConfig
  muted: boolean
  busy: boolean
  blocked?: PetId[]
}

export function usePackPresets(pets: Profile[], api?: Pick<StudioApi, 'listPacks'>) {
  const key = [...new Set(pets.flatMap(pet => pet.packId ? [pet.packId] : []))].sort().join('/')
  const [saved, set] = useState<{ key: string; presets: Record<string, Behavior | undefined> }>()
  useEffect(() => {
    if (!api || !key) return
    let live = true
    void api.listPacks().then(packs => {
      if (live) set({ key, presets: Object.fromEntries(packs.map(p => [p.packId, p.behavior])) })
    }).catch(() => { if (live) set({ key, presets: {} }) })
    return () => { live = false }
  }, [api, key])
  return { presets: saved?.key === key ? saved.presets : undefined, loading: !!api && !!key && saved?.key !== key }
}

// Resolve house defaults and roster membership at the host boundary.
// The playback layer receives only the selected, read-only references.
export function useLines(options: Options) {
  const { api, speech, tts, muted, busy, open, studio, presets, blocked } = options
  const minds = useHouseMinds(options.pets, !!options.psychology)
  const rules = usePublishedRules(options.pets, options.listRules)
  const reminderTargets = typeof options.reminders === 'object' ? options.reminders : undefined
  return useScenes({ reminders: options.reminders === true || !!reminderTargets?.size, reminderTargets,
    api, speech, voiceRevision: tts.revision, muted, busy: busy || rules.loading || minds.loading,
    lineAction: resolveLineAction }, options.pets.map(pet => ({
    pet: options.groups?.[pet.id] ? {...pet,group:options.groups[pet.id]} : pet,
    rules: rules.books?.get(pet.id), mind: minds.recipes?.get(pet.id),
    open: open.includes(pet.id),
    blocked: !!blocked?.includes(pet.id),
    libraryId: bookId({ ...pet, dialogue: pet.dialogue ?? defaultDialogue() }, studio),
    preset: pet.packId ? presets?.[pet.packId] : undefined,
  })))
}
