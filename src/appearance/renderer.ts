import { ACTION_ID, type ActionId } from './actionProtocol'
import type { DemoTime } from './demoTime'
import type { EdgeOpening } from './edgeOpening'
import type { TossImage } from './tossImages'
import type { Track } from './duetClock'
import { isDuet, mappedDuet, type DuetAction } from './duetCatalog'
import { framingFailure, invisibleModelFrame, type ModelSample, type ModelTake, type PlaybackSettings } from './model3d'
import type { Builtin, PetId } from '../preview/model'
import { actionNames, actionPose, type Action, type Gaze, type Pose } from './actions'
import { canvasFrame, type RenderFrame } from './frame'
import { createLiftRenderer } from './liftRenderer'
import { modelSwitch, type ModelOpening } from './modelSwitch'
import type { Candidate, LiftInput, Plan } from './pack'

// A live renderer and an offscreen rehearsal must agree on the visible
// rectangle. The transparent edges stay in the mask, outside that rectangle.
export function paintFrame(canvas: HTMLCanvasElement, edge: number, bitmap: ImageBitmap | HTMLCanvasElement,
  frames = 1, frame = 0, regions: Plan['regions'] = []) {
  const w = bitmap.width / frames
  if (!w || !bitmap.height || !Number.isInteger(w) || !Number.isInteger(frame)
    || frame < 0 || frame >= frames) throw Error('无法绘制形象')
  const context = canvas.getContext('2d')
  if (!context) throw Error('无法绘制形象')
  if (canvas.width !== edge || canvas.height !== edge) canvas.width = canvas.height = edge
  else context.clearRect(0, 0, edge, edge)
  const scale = edge / Math.max(w, bitmap.height)
  const width = w * scale, height = bitmap.height * scale
  const x = (edge - width) / 2, y = (edge - height) / 2
  if (frames === 1) context.drawImage(bitmap, x, y, width, height)
  else context.drawImage(bitmap, frame * w, 0, w, bitmap.height, x, y, width, height)
  return canvasFrame(canvas, context, w / bitmap.height, regions)
}

export interface VisualInput {
  instanceId?: PetId
  ownerRevision?: number
  /** Opt in only for a local throw. A work ID must never be used as the pet's asset authorization. */
  tossOwner?: string
  tossImage?: TossImage
  sourceId?: string
  localPose?: string
  onPoseEnd?: () => void
  round?: number
  /** Matching, weighted selection for an explicitly linked demo. */
  demoRoll?: number
  demoTime?: DemoTime
  target: string
  purpose: 'preview' | 'wardrobe' | 'desktop' | 'group'
  appearance: Builtin
  pose: Pose
  action?: string
  gaze?: Gaze
  lift?: LiftInput
  packId?: string | null
  revision?: string | number
  plan?: Plan
  track?: Track
  candidate?: number
  modelSettings?: PlaybackSettings
  modelSample?: ModelSample
}

export interface Viewport {
  size: number
  dpr: number
  reduced: boolean
}

export interface Selection {
  history: Map<string, number>
  roll?: number
  time?: DemoTime
  selected?: Candidate
  modelFailure?: string
  take?: ModelTake
}

// A progress message is not a failure or a substitution. In particular,
// consumers that need the original actor must still wait for its frame.
export type RenderNotice = (message: string, phase?: 'loading' | 'ready') => void

export interface RenderContext extends Viewport {
  takeModel?: ModelOpening['take']
  dropModel?(): void
  prepareEdge?: boolean
  edgeOpening?: EdgeOpening
  thumbnail?: boolean
  tossImage?: TossImage
  localPose?: string
  onPoseEnd?: () => void
  canvas: HTMLCanvasElement
  appearance: Builtin
  pose: VisualInput['pose']
  action: Action
  duet?: DuetAction
  duetOwner?: PetId
  atomic?: { action: ActionId; petId?: PetId; sourceId?: string }
  packId?: string
  plan?: Plan
  track?: Track
  candidate?: number
  modelSettings?: PlaybackSettings
  modelSample?: ModelSample
  selection: Selection
  signal: AbortSignal
  invalidate(): void
  current(): boolean
  gaze?(): Gaze | undefined
  publish(draw: () => RenderFrame, force?: boolean): void
  notice: RenderNotice
  rejectModel(reason: string): void
  audioReady(): void
  fail(message: string): void
}

export interface ModelUpdate extends Viewport {
  action: Action
  modelSettings?: PlaybackSettings
  modelSample?: ModelSample
}

export interface Player {
  freezeModel?(expire: (reason: string) => void): ModelOpening | undefined
  claimEdge?(action: string): EdgeOpening | undefined
  update?(next: ModelUpdate): boolean
  gazeChanged?(): void
  listen?(enabled: boolean): void
  dispose(): void
}

export interface Adapter {
  capabilities: { hit?: boolean; share?: boolean; audition?: boolean; motion?: boolean }
  start(context: RenderContext): Player
}
export interface Registry {
  builtin?: Adapter
  pack?: Adapter
}

// Pixel-only waits have no hit geometry. A settled peek may instead
// finish its presentation at the first paint of the same side opening.
export type Handoff = 'pixels' | { peek: string }

interface Events {
  invalidate(handoff?: Handoff): void
  ready?(frame: RenderFrame): void
  frame(frame: RenderFrame, force: boolean): void
  notice?: RenderNotice
  modelFailure?(reason: string): void
  audioReady?(): void
  terminal?(reason: string): void
}

function playbackSettings({ packId, purpose, modelSettings }: VisualInput) {
  if (!modelSettings || modelSettings.packId !== packId) return undefined
  if (purpose === 'preview' || purpose === 'wardrobe' || !('previewClip' in modelSettings)) return modelSettings
  const { previewClip, ...settings } = modelSettings
  return settings
}

function directPlayer(input: VisualInput) {
  return input.purpose === 'desktop' && !!input.instanceId && input.ownerRevision !== undefined &&
    !input.demoTime && input.demoRoll === undefined && !input.localPose && !input.lift &&
    !input.plan && !input.track && input.candidate === undefined && !input.modelSample
}

function coreModel(input: VisualInput) {
  const key = input.action ?? input.pose
  return directPlayer(input) && (!input.sourceId || input.sourceId === 'builtin')
    && Object.hasOwn(actionNames, key.startsWith('core:') ? key.slice(5) : key)
}

function canRetry(reason: string, before?: PlaybackSettings, after?: PlaybackSettings) {
  if (!!before?.lightweight !== !!after?.lightweight) return true
  if (reason !== framingFailure && reason !== invisibleModelFrame) return false
  const a = before?.view, b = after?.view
  return a?.yaw !== b?.yaw || a?.zoom !== b?.zoom || a?.x !== b?.x || a?.y !== b?.y
}

// One controller per display target. No global state keyed by pack or appearance.
export function createRenderer(canvas: HTMLCanvasElement, registry: Registry, events: Events) {
  let input: VisualInput | undefined
  let view: Viewport | undefined
  let active: { abort: AbortController; player?: Player; audition: boolean; kind: keyof Registry; ready: boolean } | undefined
  let selection: Selection = { history: new Map() }
  let visible = true
  let paused = false
  let disposed = false
  let listening = false

  const lifting = createLiftRenderer(canvas, frame => events.frame(frame, false))
  const model = modelSwitch(reason => {
    events.invalidate()
    if (reason) modelFailure(reason)
  })
  const lift = () => input?.purpose === 'desktop' && !view?.reduced ? input.lift : undefined

  function stop(keepRound = false, handoff?: Handoff, switchModel = false) {
    lifting.invalidate(keepRound)
    const previous = active
    const frozen = switchModel && model.begin(previous?.player?.freezeModel)
    active = undefined
    previous?.abort.abort()
    previous?.player?.dispose()
    if (!frozen) events.invalidate(model.clear() ? undefined : handoff)
  }

  // Ordinary playback notices (including fallback video) can change many
  // times without changing whether this source needs a model retry.
  function modelFailure(reason?: string) {
    if (selection.modelFailure === reason) return
    selection.modelFailure = reason
    events.modelFailure?.(reason ?? '')
  }

  function standard(action: string | undefined, pose: Pose) {
    const key = action?.startsWith('core:') ? action.slice(5) : action
    return key && Object.hasOwn(actionNames, key) ? key as Action : pose
  }

  function start(kind: keyof Registry, edgeOpening?: EdgeOpening) {
    if (!input || !view || paused || !visible || disposed) return
    const { appearance, pose, action, packId, purpose, plan, candidate } = input
    const adapter = registry[kind]
    const recover = (reason: string) => {
      stop()
      if (kind === 'pack' && registry.builtin) {
        events.notice?.(reason)
        start('builtin')
      } else events.terminal?.(reason)
    }
    if (!adapter || ((purpose === 'desktop' || purpose === 'group') && !adapter.capabilities.hit)
      || (purpose === 'group' && !adapter.capabilities.share)) {
      return recover('当前形象缺少所需的显示能力。')
    }
    const audition = kind === 'pack' && purpose === 'wardrobe' && !!adapter.capabilities.audition
    const abort = new AbortController()
    const current = () => !abort.signal.aborted
    const generation = { abort, audition, kind, ready: false }
    active = generation
    const fail = (reason: string) => { if (current()) recover(reason) }
    try {
      const player = adapter.start({
        takeModel: model.pending ? (id, plan) => current() ? model.take(id, plan) : undefined : undefined,
        dropModel() { if (current()) model.expire() },
        canvas, appearance, pose: action?.startsWith('core:') ? actionPose(action) : pose,
        selection, current, fail, signal: abort.signal, edgeOpening,
        prepareEdge: kind === 'pack' && !view.reduced && directPlayer(input) && input.round !== undefined &&
          input.sourceId === 'builtin' && !!action?.startsWith('interaction:edge-'),
        size: view.size, dpr: view.dpr, reduced: view.reduced || !adapter.capabilities.motion,
        action: standard(action, pose),
        localPose: kind === 'pack' && purpose === 'desktop' && !view.reduced ? input.localPose : undefined,
        onPoseEnd: input.onPoseEnd,
        atomic: kind === 'pack' && action && ACTION_ID.test(action)
          ? { action: action as ActionId, petId: input.instanceId, sourceId: input.sourceId } : undefined,
        duetOwner: !input.sourceId || input.sourceId === 'builtin' ? input.instanceId : undefined,
        duet: kind === 'pack' && (!view.reduced || selection.time?.paused) && isDuet(action) ? action : undefined,
        gaze: () => current() && !view?.reduced && (purpose === 'desktop' || purpose === 'group')
          && input?.pose === 'idle' ? input.gaze : undefined,
        invalidate() {
          if (!current()) return
          generation.ready = false
          model.clear()
          events.invalidate()
        },
        packId: kind === 'pack' ? packId ?? undefined : undefined,
        tossImage: kind === 'pack' && purpose === 'preview' && input.tossOwner && input.sourceId === 'builtin'
          && !view.reduced ? input.tossImage : undefined,
        thumbnail: purpose === 'preview' && input.target === 'chat',
        track: kind === 'pack' && purpose === 'wardrobe' ? input.track : undefined,
        plan: kind === 'pack' && purpose === 'wardrobe' ? plan : undefined,
        modelSettings: kind === 'pack' ? playbackSettings(input) : undefined,
        modelSample: kind === 'pack' && purpose === 'wardrobe' ? input.modelSample : undefined,
        candidate: kind === 'pack' && purpose === 'wardrobe' ? candidate : undefined,
        notice(...args) { if (current()) events.notice?.(...args) },
        rejectModel(reason) { if (current()) modelFailure(reason) },
        audioReady() { if (current() && audition && listening) events.audioReady?.() },
        publish(draw, force = false) {
          if (!current()) return
          try {
            model.clear()
            const frame = lifting.commit(draw(), lift(), packId ?? undefined)
            if (kind === 'builtin' && action?.startsWith('interaction:')) {
              frame.interaction = { request: action, selected: pose, media: '内置形象', reason: '没有可显示的角色素材' }
            }
            const first = !generation.ready
            generation.ready = true
            if (first) events.ready?.(frame)
            if (current()) events.frame(frame, first || force)
          } catch { fail('无法绘制形象。') }
        },
      })
      // A synchronous first draw may already have failed or retired this player.
      if (!current()) player.dispose()
      else {
        active.player = player
        if (audition) player.listen?.(listening)
      }
    } catch { fail('无法启动形象。') }
  }

  function refresh(keepRound = false, handoff?: Handoff, opening?: EdgeOpening, switchModel = false) {
    stop(keepRound, handoff, switchModel)
    if (input && visible && !paused && !disposed) {
      events.notice?.('')
      start(input.packId ? 'pack' : 'builtin', opening)
    }
  }

  return {
    update(next: VisualInput, viewport: Viewport) {
      if (disposed) return
      // Adding or removing a mirror must not restart a compatible source.
      const presentationChanged = input?.purpose !== next.purpose
      const desktop = (purpose: VisualInput['purpose']) => purpose === 'desktop' || purpose === 'group'
      const shared = registry[next.packId ? 'pack' : 'builtin']?.capabilities.share
      const sameOwner = input && desktop(input.purpose) && desktop(next.purpose)
      // Profile edits (including a new copy) need not restart a compatible
      // live player. They do revoke any outstanding load or pixel handoff.
      const ownerChanged = input?.ownerRevision !== next.ownerRevision
      // Edge poses carry an owner's prepared follow-up even after their
      // first paint. Crossing the direct/group boundary also retires it.
      const edge = /^interaction:edge-(peek|show)-(left|right)$/.test(next.action ?? '')
      const resourceChanged = !input || next.instanceId !== input.instanceId || next.target !== input.target
        || next.tossOwner !== input.tossOwner
        || (model.pending && !coreModel(next))
        || next.revision !== input.revision || next.packId !== input.packId || (presentationChanged && !sameOwner)
        || (ownerChanged && (!active?.ready || edge))
        || (edge && directPlayer(input) !== directPlayer(next))
      const modeChanged = input?.modelSettings?.mode !== next.modelSettings?.mode
      const newRound = input?.round !== next.round || input?.demoRoll !== next.demoRoll || input?.sourceId !== next.sourceId
        || input?.localPose !== next.localPose
      const bound = (action?: string) => !!action && (ACTION_ID.test(action) || mappedDuet(action))
      const atomicChange = bound(input?.action) || bound(next.action)
      const mappingChanged = atomicChange && (input?.modelSettings?.clips !== next.modelSettings?.clips
        || input?.modelSettings?.previewClip !== next.modelSettings?.previewClip)
      // A slow frame can skip an entire bounce between two descents.
      // The second occurrence still needs its own draw and receipt.
      const actionChanged = !input || mappingChanged || newRound || modeChanged || input.tossImage !== next.tossImage
        || (next.action ?? next.pose) !== (input.action ?? input.pose)
        || next.candidate !== input.candidate || next.plan !== input.plan || next.track !== input.track
      // A different budget or a corrected view can rescue a failed model. Healthy
      // scenes still switch quality in place without losing their clock.
      const retryModel = selection.modelFailure && input
        && canRetry(selection.modelFailure, playbackSettings(input), playbackSettings(next))
      if (resourceChanged || retryModel || input?.modelSettings?.mode !== next.modelSettings?.mode) modelFailure()
      const changed = resourceChanged || actionChanged || (presentationChanged && !shared)
        || input?.modelSample !== next.modelSample
        || input?.modelSettings !== next.modelSettings || input?.pose !== next.pose
        || input?.appearance !== next.appearance || view?.size !== viewport.size
        || view?.dpr !== viewport.dpr || view?.reduced !== viewport.reduced
      const canUpdate = !resourceChanged && !retryModel && !newRound && !(atomicChange && actionChanged) && input?.candidate === next.candidate && input?.plan === next.plan
        && input?.track === next.track && input?.modelSettings?.mode === next.modelSettings?.mode && (!presentationChanged || shared)
      const gazeChanged = next.gaze?.x !== input?.gaze?.x || next.gaze?.y !== input?.gaze?.y
      // A local throw can bridge consecutive phases of a single run. Other
      // previews, new throws and changes of owner still erase immediately.
      const sameThrow = next.purpose === 'preview' && !!next.tossOwner && next.round !== undefined
        && next.round === input?.round && !viewport.reduced
      const handoff = !!(input && (sameThrow || (next.instanceId && sameOwner)) && next.packId && active?.kind === 'pack'
        && !resourceChanged && !ownerChanged && !presentationChanged && (actionChanged || input.pose !== next.pose)
        && input.appearance === next.appearance && (input.sourceId ?? 'builtin') === (next.sourceId ?? 'builtin')
        && input.modelSettings === next.modelSettings && input.modelSample === next.modelSample
        && input.candidate === next.candidate && input.plan === next.plan && input.track === next.track
        && view?.size === viewport.size && view.dpr === viewport.dpr && view.reduced === viewport.reduced)
      // A matching live peek bridges decoding, including a cold cache miss.
      // Only transfer a decoded strip within the same binding and owner.
      const direct = handoff && active?.ready && !viewport.reduced && input && directPlayer(input) && directPlayer(next)
      const switchModel = handoff && atomicChange && !viewport.reduced && !!input && coreModel(input) && coreModel(next)
      const peek = direct && input?.sourceId === 'builtin' && next.sourceId === 'builtin'
        && input.round === next.round && /^interaction:edge-peek-(left|right)$/.test(input.action ?? '')
        && next.action === input.action?.replace('edge-peek-', 'edge-show-') ? input.action : undefined
      const ordinaryIdle = next.action === 'idle' && next.pose === 'idle' &&
        next.round === undefined && next.sourceId === undefined
      const opening = direct && next.action && (peek || ordinaryIdle) ? active?.player?.claimEdge?.(next.action) : undefined
      input = next
      view = viewport
      // Pointer updates cannot change the action, reset a clock or reload a pack.
      if (!changed) {
        lifting.update(lift(), next.packId ?? undefined)
        if (gazeChanged && !view.reduced) active?.player?.gazeChanged?.()
        return
      }
      if (canUpdate && active?.player?.update?.({
        ...viewport, action: standard(next.action, next.pose),
        modelSettings: playbackSettings(next),
        modelSample: next.purpose === 'wardrobe' ? next.modelSample : undefined,
      })) return
      if (resourceChanged || actionChanged) {
        selection = { roll: next.demoRoll, time: desktop(next.purpose) ? next.demoTime : undefined,
          history: resourceChanged || next.demoRoll !== undefined ? new Map() : selection.history,
          modelFailure: selection.modelFailure }
      }
      const transition = peek ? { peek } : handoff ? 'pixels' : undefined
      try { refresh(!resourceChanged && !modeChanged && !!lift(), transition, opening, switchModel) }
      finally { opening?.take()?.close() }
    },
    visible(value: boolean) {
      if (disposed || visible === value) return
      visible = value
      refresh()
    },
    pause() {
      if (disposed || paused) return
      paused = true
      stop()
    },
    resume() {
      if (disposed || !paused) return
      paused = false
      refresh()
    },
    listen(value: boolean) {
      if (disposed || listening === value) return
      listening = value
      if (active?.audition) active.player?.listen?.(value)
    },
    dispose() {
      if (disposed) return
      disposed = true
      stop()
      input = undefined
      modelFailure()
      selection.history.clear()
    },
  }
}
