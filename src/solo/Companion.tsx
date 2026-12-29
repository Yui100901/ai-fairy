import { invoke } from '@tauri-apps/api/core'
import { useMemo } from 'react'
import { bindActions } from './actions'
import { FloatingPet } from '../pet/FloatingPet'
import { useSingleScene, type SceneContent } from '../runtime/presenter'
import { useSpeech } from '../voice/speech'
import { profile, soloHost, type Info } from './host'

const content: SceneContent = {
  loadBook: id => invoke('solo_book', { id }),
  readAudio: token => invoke('solo_audio', { token }),
}

export function Companion({ state }: { state: Info }) {
  const pet = useMemo(() => profile(state), [state])
  const catalog = state.content?.catalog
  const { rules, shortcut, lineAction } = useMemo(() => bindActions(pet, catalog), [pet, catalog])
  const host = useMemo(() => soloHost(pet, shortcut), [pet, shortcut])
  const muted = state.preferences.muted || !state.shown
  // The single playback queue belongs to this view, never to a copy or the
  // settings panel. Original audio needs no voice discovery or service.
  const owners = useMemo(() => [pet], [pet])
  const audio = [...state.manifest.required, ...state.manifest.optional].includes('audio')
  const speech = useSpeech(!muted && audio, undefined, owners, undefined, false)
  useSingleScene({ lineAction, speech, muted, busy: false, voiceRevision: 1, api: content }, {
    pet, rules, open: state.shown, blocked: !state.shown, libraryId: state.content?.libraryId ?? undefined,
  })
  return state.shown ? <FloatingPet pet={pet} host={host} /> : null
}
