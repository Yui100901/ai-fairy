import { createContext, useContext } from 'react'
import { lineChannel } from '../studio/scenes'

export interface SceneEnvironment {
  now(): number
  random(): number
  delay(callback: () => void, ms: number): number
  cancel(handle?: number): void
  visible(): boolean
  watch(change: () => void): () => void
  channel: typeof lineChannel
}

// A single owner supplies these services. A standalone window can use a local
// bus and its own visibility, independently of a settings view or a house.
export const pageEnvironment: SceneEnvironment = {
  now: () => Date.now(),
  random: () => Math.random(),
  delay: (callback, ms) => window.setTimeout(callback, ms),
  cancel: handle => window.clearTimeout(handle),
  visible: () => !document.hidden,
  watch(change) {
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  },
  channel: lineChannel,
}

export const RuntimeEnvironment = createContext(pageEnvironment)
export const useEnvironment = () => useContext(RuntimeEnvironment)
