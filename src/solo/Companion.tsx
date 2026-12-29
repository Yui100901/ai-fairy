import { useMemo } from 'react'
import { FloatingPet } from '../pet/FloatingPet'
import { useSingleScene } from '../runtime/presenter'
import { useSpeech } from '../voice/speech'
import { profile, soloHost, type Info } from './host'

export function Companion({ state }: { state: Info }) {
  const pet = useMemo(() => profile(state), [state])
  const host = useMemo(() => soloHost(pet), [pet])
  const muted = state.preferences.muted || !state.shown
  // The single playback queue belongs to this view, never to a copy or the
  // settings panel. No system voices are discovered by the sample host.
  const owners = useMemo(() => [pet], [pet])
  const speech = useSpeech(false, undefined, owners)
  useSingleScene({ speech, muted, busy: false, voiceRevision: 1 }, {
    pet, open: state.shown, blocked: !state.shown,
  })
  return state.shown ? <FloatingPet pet={pet} host={host} /> : null
}
