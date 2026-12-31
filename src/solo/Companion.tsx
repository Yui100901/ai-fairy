import { useDiary, useReminders } from '../calendar/runtime'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useMemo } from 'react'
import { useSoloScene } from './scene'
import { bindActions } from './actions'
import { useDockSettings, useEdgeRecall } from '../pet/dock'
import { FloatingPet } from '../pet/FloatingPet'
import { useSingleScene, type SceneContent } from '../runtime/presenter'
import { useSpeech } from '../voice/speech'
import { useServices } from './services'
import { useLinks } from './links'
import { soloHost, type Info } from './host'

const content: SceneContent = {
  loadBook: id => invoke('solo_book', { id }),
  readAudio: token => invoke('solo_audio', { token }),
}

export function Companion({ state }: { state: Info }) {
  const { pet, pets, speechEnabled, tts, snapshot, loaded } = useServices(state)
  const live = state.manifest.preset === 'full' ? state.links : undefined
  useLinks(pet, live, state.shown)
  const quota = !!live?.quota
  const catalog = state.content?.catalog
  const { resolveRule, shortcut, lineAction } = useMemo(() => bindActions(pet, catalog), [pet, catalog])
  const mind = useSoloScene([state.key, state.copies.mode, state.copies.extra].join('/'), resolveRule)
  const quiet = state.preferences.muted
  const host = useMemo(() => soloHost(pet, shortcut, quota, quiet), [pet, shortcut, quota, quiet])
  const { update } = useDockSettings(pet.id)
  const reset = useCallback(() => update({ mode: 'free', free: undefined, position: undefined }), [update])
  useEdgeRecall(state.shown ? undefined : host, reset)
  const muted = state.preferences.muted || !state.shown
  // The single playback queue belongs to this view, never to a copy or the
  // settings panel. Original audio needs no voice discovery or service.
  const audio = [...state.manifest.required, ...state.manifest.optional].includes('audio')
  const speech = useSpeech(!muted && (audio || speechEnabled), snapshot?.tts, pets, tts, speechEnabled)
  const diary = useDiary(state.key, pet.id)
  const lines = useSingleScene({ reminders: diary.active, lineAction, speech, muted, busy: false, voiceRevision: snapshot?.tts?.revision ?? 0, api: content }, {
    pet, mind, open: state.shown && loaded, blocked: !state.shown || !loaded, libraryId: state.content?.libraryId ?? undefined,
  })
  useReminders({ diary, pets: [pet], busy: muted || !loaded, celebrate: lines.celebrate })
  return state.shown ? <FloatingPet pet={pet} host={host} /> : null
}
