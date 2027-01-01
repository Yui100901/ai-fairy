import { demoElapsed } from './demoTime'
import { invoke } from '@tauri-apps/api/core'
import { resourceSnapshot } from './diagnostics'
import { modelFrame } from './modelFrame'
import { revisionOf, sceneLifetime, type ModelOpening } from './modelSwitch'
import { hitThreshold, pointAlpha } from './frame'
import { modelClock, modelLimit, modelPool } from './modelBudget'
import { actionNames, type Action } from './actions'
import { framingFailure, invisibleModelFrame, modelRange, selectModelTake,
  type ModelInfo, type ModelTake, type OpeningView } from './model3d'
import type { Plan } from './pack'
import type { ModelUpdate, Player, RenderContext } from './renderer'
import type { Scene } from './three'

const pool = modelPool()
let pending: Promise<typeof import('./three')> | undefined

function loadEngine() {
  pending ??= import('./three').catch(error => { pending = undefined; throw error })
  return pending
}

export function freeModelSlots() {
  return modelLimit - pool.active
}

// Shared by live playback and silent rehearsals. The abort signal owns the
// reservation even while import, IPC or parsing is still pending.
export async function loadModel(packId: string, model: ModelInfo, revision: string | undefined,
  fail: (message: string) => void, signal: AbortSignal, opening?: OpeningView) {
  signal.throwIfAborted()
  const input = pool.acquire([packId, model.assetId, revision ?? ''].join('/'),
    () => invoke<ArrayBuffer>('read_pack_model', { packId, assetId: model.assetId, ...(revision ? { revision } : {}) }))
  signal.addEventListener('abort', input.release, { once: true })
  try {
    const [engine, bytes] = await Promise.all([loadEngine(), input.bytes])
    signal.throwIfAborted()
    const scene = await engine.openScene(bytes, model, fail, signal, opening)
    if (signal.aborted) { scene.dispose(); signal.throwIfAborted() }
    return scene
  } catch (error) {
    signal.removeEventListener('abort', input.release)
    input.release()
    throw error
  }
}

export function playModel(ctx: RenderContext, packId: string, plan: Plan, fallback: (reason: string) => void): Player {
  const model = plan.model!
  const { canvas } = ctx
  let owner = sceneLifetime(fail)
  let frozen = false
  let settings: ModelUpdate = ctx
  let take: ModelTake | undefined
  let origin: number | undefined
  let ended = false
  let moving = false
  let blankFrames = 0
  let published: ReturnType<typeof modelFrame> | undefined
  let pose = 0
  let refreshMask = true
  let scene: Scene | undefined
  const current = () => ctx.current() && !owner.controller.signal.aborted
  const clock = modelClock((edge, delta, physics) => {
    if (!current() || !scene) return
    let returnedToIdle = false
    if (take) {
      const now = performance.now()
      origin ??= now
      const time = ctx.selection.time
      const sample = settings.modelSample ?? (time && (!settings.reduced || time.paused)
        ? { elapsedMs: demoElapsed(time), timing: time }
        : { elapsedMs: settings.reduced ? 0 : now - origin, gaze: ctx.gaze?.() })
      const range = take.clip && modelRange(model, take.clip)
      ended = !time && !settings.modelSample && !!range && take.clip?.cut.mode !== 'loop'
        && sample.elapsedMs >= range.end - range.start
      returnedToIdle = ended && take.clip?.cut.mode === 'once'
      if (returnedToIdle) scene.update('idle', settings.modelSettings, true)
      else scene.seek?.(sample)
      if (ended) resourceSnapshot(canvas, { ...scene.stats(), clocks: 0, animations: 0 })
    }
    const frame = scene.draw(edge, delta, physics, ctx.gaze?.())
    if (!current()) return
    const output = canvas.getContext('2d')
    if (!output) throw Error()
    published?.retire()
    if (canvas.width !== edge || canvas.height !== edge) canvas.width = canvas.height = edge
    else output.clearRect(0, 0, edge, edge)
    output.drawImage(frame, 0, 0, edge, edge)
    const active = modelFrame(canvas, output, plan.regions)
    // A texture may discard even an opaque base color. Let a short animated
    // lead-in advance on the existing clock without reporting a blank frame.
    // A new static view may crop away the only opaque part of a texture.
    // Never poll a running animation or an explicitly sampled timeline.
    const inspect = !published || (!moving && refreshMask && !settings.modelSample && !ctx.selection.time)
    if (inspect && scene.checkAlpha && !active.hasPixels()) {
      active.retire()
      if (!moving || ended || ++blankFrames >= 3) fail(invisibleModelFrame)
      return
    }
    ctx.publish(() => {
      published = active
      if (take && plan.requestedAction?.startsWith('interaction:')) {
        // A completed one-shot now draws idle. Retire the old joints even
        // when the same bones are still projectable in the neutral pose.
        if (returnedToIdle) published.frame.fallback = '待机'
        published.frame.interaction = returnedToIdle ? {
          request: plan.requestedAction, selected: 'core:idle', media: '三维静态姿态', reason: '动作播放完毕',
        } : {
          request: plan.requestedAction, selected: take.action, markers: take.clip?.cut.markers,
          media: take.clip && !settings.reduced ? '三维动画' : '三维静态姿态', reason: take.reason,
        }
      }
      const drawn = pose
      const live = () => (current() || frozen) && active === published
      active.frame.project = name => live() ? scene?.project?.(name) : undefined
      active.frame.spatial = {
        pick(u, v, zones) {
          if (!zones.length || !live() || drawn !== pose
            || pointAlpha(active.frame, u, v) < hitThreshold) return
          return scene?.spatial?.pick(u, v, zones)
        },
      }
      return published.frame
    }, refreshMask || returnedToIdle)
    refreshMask = false
  }, () => fail('三维绘制失败，可重试或使用轻量显示。'), () => !ended)

  function dispose() {
    if (frozen || owner.controller.signal.aborted) return
    published?.retire()
    clock.dispose()
    owner.controller.abort()
    scene?.dispose()
    if (scene) resourceSnapshot(canvas, scene.stats())
  }
  function freezeModel(expire: (reason: string) => void): ModelOpening | undefined {
    const revision = revisionOf(packId, plan)
    if (!revision || !current() || !published || !scene || frozen) return
    const held = scene
    frozen = true
    clock.dispose()
    owner.lost = expire
    resourceSnapshot(canvas, { ...held.stats(), animations: 0, clocks: 0 })
    return {
      take(id, next) {
        if (!frozen || id !== packId || revisionOf(id, next) !== revision ||
          next.model?.assetId !== model.assetId || next.model.type !== model.type) return
        frozen = false
        published?.retire()
        return { scene: held, owner }
      },
      dispose() {
        if (!frozen) return
        frozen = false
        dispose()
      },
    }
  }
  function fail(reason: string) {
    if (!current()) return
    dispose()
    ctx.invalidate()
    fallback(reason)
  }
  function update(next: ModelUpdate) {
    if (!current()) return false
    settings = next
    if (scene) {
      try {
        pose++
        if (take) {
          const key = take.action.startsWith('core:') ? take.action.slice(5) : ''
          const pose = Object.hasOwn(actionNames, key) ? key as Action : next.action
          scene.update(pose, next.modelSettings, next.reduced, take)
        } else scene.update(next.action, next.modelSettings, next.reduced)
        const stats = scene.stats()
        resourceSnapshot(canvas, take && next.modelSample ? { ...stats, clocks: 0, animations: 0 } : stats)
        // Static models may never draw again. Refresh even inside the normal
        // hit-map throttle when a pose, view, pixel ratio or size changes.
        refreshMask = true
        moving = !next.reduced && (take ? !!take.clip && !next.modelSample : scene.animated)
        clock.refresh({ ...next, lightweight: next.modelSettings?.lightweight }, moving)
      } catch (error) {
        fail(error instanceof Error && error.message === framingFailure ? framingFailure : '模型动作或取景不可用，请重试。')
      }
    }
    return true
  }
  async function load() {
    if (ctx.takeModel) {
      // The transferred scene draws synchronously. Install the player
      // before publishing, as a first-paint callback can tear it down.
      await Promise.resolve()
      if (!current()) return
    }
    ctx.notice('正在加载本地三维形象…', 'loading')
    if (plan.modelBinding) {
      take = ctx.selection.take ?? selectModelTake(plan, packId, settings.modelSettings, ctx.selection.history, ctx.candidate ?? ctx.selection.time?.clip,
        ctx.selection.roll === undefined ? undefined : () => ctx.selection.roll!)
      ctx.selection.take = take
    }
    const opening = ctx.takeModel?.(packId, plan)
    if (opening) {
      owner = opening.owner
      owner.lost = fail
    }
    const revision = plan.modelBinding?.revision ?? plan.modelRevision
    const result = opening?.scene ?? await loadModel(packId, model, revision,
      owner.report, owner.controller.signal, () => settings.modelSettings)
    if (!current()) { result.dispose(); return }
    scene = result
    ctx.notice(take?.reason ?? '')
    update(settings)
    if (opening && !published && current()) ctx.invalidate()
  }
  // Native errors may carry paths. Only forward local rendering messages.
  void load().catch(error => fail(error instanceof Error && /^(当前|模型|三维|请按)/.test(error.message)
    ? error.message : '无法加载三维形象，请检查模型或 WebGL 2 支持后重试。'))
  return {
    dispose, update, freezeModel,
    gazeChanged() {
      // Moving scenes already sample on their bounded clock. Static avatars
      // need just one frame for a new direction, including a return to rest.
      if (current() && scene && model.type === 'vrm' && !scene.animated && !settings.reduced) {
        clock.refresh({ ...settings, lightweight: settings.modelSettings?.lightweight }, false)
      }
    },
  }
}
