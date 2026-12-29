import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useMemo, useState } from 'react'
import type { ChatApi } from '../panels/chat/api'
import type { Profile, Snapshot } from '../profiles/model'
import { ttsApi } from '../voice/ttsApi'
import { profile, type Info } from './host'

const networkTts = { ...ttsApi, requireExplicitLineTts: true }
export const chat: ChatApi = {
  send: ({ previewId, omitMemory, ...request }, text, receive) =>
    invoke('send_chat', { request, text, stream: new Channel<string>(receive), previewId, omitMemory }),
  cancel: request => invoke('cancel_chat', { request }),
  reset: target => invoke('reset_chat', { target }),
}

export function services(state: Info) {
  const offered = [...state.manifest.required, ...state.manifest.optional]
  const online = state.manifest.preset !== 'offline'
  const network = online && offered.includes('networkVoice')
  const voice = network || offered.includes('systemVoice')
  const memory = online && offered.includes('memory')
  const model = online && offered.includes('chat')
  return { network, voice, memory, model, available: memory || model || voice }
}

// Service revisions and grants belong to the original pet. The settings
// window never replaces its wardrobe, position, or current copy count.
function overlay(state: Info, saved?: Profile): Profile {
  const visual = profile(state)
  if (!saved || saved.id !== visual.id) return visual
  return { ...visual, chat: saved.chat, tts: saved.tts, grant: saved.grant, revision: saved.revision,
    generation: saved.generation, dialogue: saved.dialogue }
}

export function useServices(state: Info) {
  const features = services(state)
  const enabled = state.services === true && features.available
  const [saved, set] = useState<Snapshot>()
  const slot = enabled ? saved : undefined
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!enabled) { set(undefined); fail(false); return }
    let active = true
    let serial = 0
    const refresh = () => {
      const version = ++serial
      void invoke<Snapshot>('solo_services').then(data => {
        if (data.status !== 'ready' || data.pets.length !== 1 || data.pets[0]?.id !== 'pet-' + state.manifest.release) throw Error()
        if (active && serial === version) { set(data); fail(false) }
      }).catch(() => {
        if (active && serial === version) { set(undefined); fail(true) }
      })
    }
    const subscription = listen('solo-services-changed', refresh)
    void subscription.then(() => { if (active) refresh() }, () => { if (active) fail(true) })
    return () => { active = false; void subscription.then(stop => stop(), () => {}) }
  }, [enabled, state.manifest.release])
  const pet = useMemo(() => overlay(state, slot?.pets[0]), [state, slot])
  const pets = useMemo(() => [pet], [pet])
  const snapshot = useMemo(() => slot && { ...slot, pets }, [slot, pets])
  const voice = !!slot && features.voice && pet.tts?.disabled === false
  return { ...features, loaded: !enabled || failed || !!slot, failed: failed || state.services === false, pet, pets, snapshot,
    speechEnabled: voice, tts: features.network ? networkTts : undefined }
}
