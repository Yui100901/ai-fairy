import { actionNames, type Action, type Gaze } from './actions'
import { sampleModelClip } from './modelTimeline'
import { sampleTime, type Cut, type Timing } from './atomic'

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

export interface ModelCut { index: number; weight: number; cut: Cut }
export interface ModelBinding {
  packId: string
  revision: string
  slots: { action: string; clips: ModelCut[] }[]
}
export interface ModelSample {
  elapsedMs: number
  timing?: Timing
  expression?: string
  gaze?: Gaze
}

export interface ModelTake {
  action: string
  revision: string
  clip?: ModelCut
  reason?: string
}

export interface ModelSource {
  modelBinding?: ModelBinding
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

export function modelRange(model: ModelInfo, clip: ModelCut) {
  const duration = model.animations[clip.index]?.duration
  if (duration === undefined || !Number.isFinite(duration) || duration <= 0 || !Number.isInteger(clip.index)
    || clip.index < 0 || clip.index >= 128) return
  const start = clip.cut.inMs ?? 0
  const end = clip.cut.outMs ?? duration * 1000
  if (!(start >= 0 && start < end && end <= Math.round(duration * 1000) + .5)) return
  return { start, end }
}

export function sampleModel(model: ModelInfo, clip: ModelCut, sample: ModelSample) {
  const range = modelRange(model, clip)
  if (!range) throw Error('模型片段已更换或裁剪超出范围。')
  if (sample.timing) return sampleTime(range, clip.cut, sample.elapsedMs, sample.timing)
  // The standalone player has no director's markers. Its timeline is local
  // to this cut; the mixer always receives the original clip's absolute time.
  const source = model.animations[clip.index]!
  const timeline = { index: clip.index, name: source.name, durationMs: range.end - range.start }
  return range.start + sampleModelClip(timeline, Math.max(0, sample.elapsedMs), clip.cut.mode).timeMs
}

export function modelChoices(model: ModelInfo, binding: ModelBinding, settings?: PlaybackSettings) {
  for (const slot of binding.slots) {
    const key = slot.action.startsWith('core:') ? slot.action.slice(5) : ''
    const local = settings?.packId === binding.packId && Object.hasOwn(actionNames, key)
      ? settings.clips?.[key as Action] : undefined
    if (local === null) continue
    const clips: ModelCut[] = local === undefined ? slot.clips
      : [{ index: local, weight: 1, cut: { mode: 'loop', markers: [] } }]
    const available = clips.filter(clip => modelRange(model, clip) !== undefined)
    if (available.length) return { action: slot.action, clips: available }
  }
}

// The coordinator can pin a candidate. Local playback instead makes one
// weighted draw per round, scoped to this installation and this renderer.
export function selectModelTake(source: ModelSource & { requestedAction?: string }, packId: string,
  settings: PlaybackSettings | undefined, history: Map<string, number>, candidate?: number,
  random = Math.random): ModelTake | undefined {
  const { model, modelBinding: binding, requestedAction } = source
  if (!model || !binding || settings?.previewClip !== undefined) return
  if (binding.packId !== packId || !binding.revision) throw Error('模型已更换，请重新预检。')
  const { revision } = binding
  const resolved = modelChoices(model, binding, settings)
  if (!resolved) return { revision, action: 'core:idle', reason: '没有可用片段，保持三维静态姿态。' }
  const { action, clips } = resolved
  const key = ['3d', revision, action].join('/')
  let index = candidate
  if (index === undefined) {
    const pool = clips.map((clip, i) => ({ clip, i })).filter(item => clips.length === 1 || item.i !== history.get(key))
    let target = pool.length === 1 ? 0 : random() * pool.reduce((sum, item) => sum + item.clip.weight, 0)
    index = pool.find(item => (target -= item.clip.weight) < 0)?.i
  }
  if (index === undefined || !clips[index]) throw Error('模型片段候选已失效。')
  history.set(key, index)
  return { action, revision, clip: clips[index], reason: action === requestedAction ? undefined
    : (requestedAction ?? '请求动作') + ' 缺少三维片段，改用 ' + action + '。' }
}

export function modelContact(take: ModelTake, requested: string, markerId: string) {
  if (take.action !== requested || !take.clip) return
  const markers = take.clip.cut.markers.filter(marker => marker.id === markerId)
  const marker = markers[0]
  if (markers.length !== 1 || !marker || !!marker.node === !!marker.bone) return
  if (marker.bone) return 'bone:' + marker.bone
  const node = marker.node!
  return /^(node|bone):/.test(node) ? 'node:' + node : node
}

// A stale, fractional or out-of-range preview index is never handed to the mixer.
export function playbackClip(model: ModelInfo, action: Action, settings?: Pick<PlaybackSettings, 'clips' | 'previewClip'>) {
  const index = settings?.previewClip
  if (index === null) return { index: undefined, audition: true }
  if (index !== undefined && Number.isInteger(index) && model.animations[index]) return { index, audition: true }
  return { index: modelClip(model, action, settings?.clips), audition: false }
}
