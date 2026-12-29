import type { Action } from './actions'

export type DisplayMode = '2d' | '3d'
// The author always points at a clip. A local null explicitly removes a
// direct binding, so resolution may continue through related actions.
export type ClipOverrides = Partial<Record<Action, number | null>>
export type ClipMap = Partial<Record<Action, number>>
export interface ModelView { yaw: number; zoom: number; x: number; y: number }
export const autoView: Readonly<ModelView> = { yaw: 0, zoom: 1, x: 0, y: 0 }

// Only native-inspected metadata crosses the bridge. No src, module or URL.
export interface ModelInfo {
  assetId: number
  type: 'glb' | 'vrm'
  view: ModelView
  clips: ClipMap
  animations: { name: string; duration: number }[]
  expressions: string[]
  title?: string
  authors?: string[]
  license?: string
  version?: string
}

export interface ModelSettings {
  packId: string
  mode?: DisplayMode
  lightweight?: boolean
  view?: ModelView
  clips?: ClipOverrides
}

// Transient playback controls. Only preview targets may select a raw clip.
// undefined follows the action mapping, null stops even a mapped idle clip.
export interface PlaybackSettings extends ModelSettings {
  previewClip?: number | null
}

export interface ModelSource {
  preferred?: DisplayMode
  model?: ModelInfo
}

interface Resources extends ModelSource {
  candidates: readonly unknown[]
  posterAvailable: boolean
}

// A finite, per-attempt list. Never write a fallback back into the profile.
// A poster is not an independent image, and an explicit 2D choice must not
// start the GPU as a side effect of an image failing to load.
export function displayOrder(plan: Resources, packId: string, settings?: ModelSettings) {
  const has2d = plan.candidates.length > 0
  const mode = settings?.packId === packId ? settings.mode : undefined
  const order: (DisplayMode | 'poster' | 'builtin')[] = []
  if (plan.model && (!has2d || (mode ?? plan.preferred) === '3d')) order.push('3d')
  if (has2d) order.push('2d')
  if (plan.posterAvailable) order.push('poster')
  order.push('builtin')
  return order
}

const related: Partial<Record<Action, Action[]>> = {
  touched: ['happy', 'playing'], playing: ['happy', 'touched'], happy: ['touched', 'playing'],
  done: ['happy', 'playing', 'touched'], restored: ['happy', 'playing', 'touched'],
  moving: ['dragging'], dragging: ['moving', 'touched'], sleep: ['tired'], tired: ['sleep'],
  low: ['tired', 'sleep'], empty: ['tired', 'sleep'], thinking: ['listening', 'talking'],
  listening: ['thinking'], talking: ['thinking'],
}

// Resolve by index, not display name. Empty and duplicate clip names are valid.
export function modelClip(model: ModelInfo, action: Action, overrides?: ClipOverrides) {
  for (const key of [action, ...(related[action] ?? []), 'idle'] as const) {
    const local = overrides?.[key]
    if (local === null) continue
    const index = local ?? model.clips[key]
    if (index !== undefined && Number.isInteger(index) && model.animations[index]) return index
  }
  return undefined
}

// A stale, fractional or out-of-range preview index is never handed to the mixer.
export function playbackClip(model: ModelInfo, action: Action, settings?: Pick<PlaybackSettings, 'clips' | 'previewClip'>) {
  const index = settings?.previewClip
  if (index === null) return { index: undefined, audition: true }
  if (index !== undefined && Number.isInteger(index) && model.animations[index]) return { index, audition: true }
  return { index: modelClip(model, action, settings?.clips), audition: false }
}
