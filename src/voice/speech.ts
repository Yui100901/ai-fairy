import { useEffect, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Turn } from '../panels/chat/useConversation'

function localVoices() {
  try {
    return (window.speechSynthesis?.getVoices() ?? []).filter(voice => voice.localService === true)
  } catch { return [] }
}

export function useLocalVoices(active = true) {
  const [voices, set] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    if (!active || !window.speechSynthesis) return
    const refresh = () => set(localVoices())
    refresh()
    window.speechSynthesis.addEventListener?.('voiceschanged', refresh)
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', refresh)
  }, [active])
  return voices
}

// Profile.voice is limited to 48 characters. Long platform URIs are common.
export function voiceKey(voice: SpeechSynthesisVoice) {
  const id = voice.voiceURI || voice.name
  if (id.length <= 48 && id.trim() === id) return id
  let hash = 0
  for (const c of id) hash = Math.imul(hash, 31) + c.charCodeAt(0) | 0
  return 'local-' + (hash >>> 0).toString(16)
}

function select(voices: SpeechSynthesisVoice[], preferred: string) {
  if (preferred) return voices.find(v => voiceKey(v) === preferred || v.name === preferred)
  return voices.find(v => /^zh(-|$)/i.test(v.lang)) ?? voices.find(v => v.default) ?? voices[0]
}

type Entry = { id: PetId; name: string; voice: string; message: string; text: string }

// Keep a single utterance in the system queue. Re-enumerate before every
// handoff so an unplugged or removed local voice cannot fall back to a remote one.
function playback(present: (name: string) => void, fail: (message: string) => void) {
  let waiting: Entry[] = []
  let active: Entry | undefined
  function next() {
    if (active) return
    const entry = waiting.shift()
    if (!entry) {
      present('')
      return
    }
    active = entry
    const done = (failed: boolean) => {
      if (active !== entry) return
      active = undefined
      if (failed) fail('本地朗读不可用，请检查系统音色。')
      next()
    }
    const voice = select(localVoices(), entry.voice)
    if (!voice) return done(true)
    try {
      const utterance = new SpeechSynthesisUtterance(entry.text)
      utterance.voice = voice
      utterance.lang = voice.lang
      utterance.onend = () => done(false)
      utterance.onerror = () => done(true)
      present(entry.name)
      window.speechSynthesis.speak(utterance)
    } catch { done(true) }
  }

  function stop(id?: PetId) {
    waiting = waiting.filter(entry => id && entry.id !== id)
    if (!active || (id && active.id !== id)) return
    active = undefined
    window.speechSynthesis?.cancel()
    present('')
    // Let all bindings invalidated by this render remove their queued replies
    // before offering the next one to the operating system.
    if (waiting.length) queueMicrotask(next)
  }

  function read(pet: Profile, turn: Turn) {
    if (active?.message === turn.id || waiting.some(entry => entry.message === turn.id)) return
    fail('')
    waiting.push({ id: pet.id, name: pet.name, voice: pet.voice, message: turn.id, text: turn.reply })
    next()
  }
  return { stop, read }
}

export function useSpeech(enabled: boolean) {
  const voices = useLocalVoices(enabled)
  const [name, present] = useState('')
  const [error, fail] = useState('')
  const [queue] = useState(() => playback(present, fail))
  useEffect(() => {
    if (!enabled) {
      queue.stop()
      fail('')
      return
    }
    const stop = () => queue.stop()
    const hidden = () => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', hidden)
    document.addEventListener('freeze', stop)
    window.addEventListener('pagehide', stop)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      document.removeEventListener('freeze', stop)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [enabled, queue])

  return { ...queue, name, error, available: (pet: Profile) => enabled &&
    !!window.SpeechSynthesisUtterance && !!select(voices, pet.voice) }
}

export type Speech = ReturnType<typeof useSpeech>
