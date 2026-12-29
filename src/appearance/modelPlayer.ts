import { invoke } from '@tauri-apps/api/core'
import { resourceSnapshot } from './diagnostics'
import { modelFrame } from './modelFrame'
import { modelClock, modelPool } from './modelBudget'
import type { Plan } from './pack'
import type { ModelUpdate, Player, RenderContext } from './renderer'
import type { Scene } from './three'

const pool = modelPool()
let pending: Promise<typeof import('./three')> | undefined

function loadEngine() {
  pending ??= import('./three').catch(error => { pending = undefined; throw error })
  return pending
}

export function playModel(ctx: RenderContext, packId: string, plan: Plan, fallback: (reason: string) => void): Player {
  const model = plan.model!
  const { canvas } = ctx
  const abort = new AbortController()
  let settings: ModelUpdate = ctx
  let published: ReturnType<typeof modelFrame> | undefined
  let refreshMask = true
  let scene: Scene | undefined
  let input: ReturnType<typeof pool.acquire> | undefined
  const current = () => ctx.current() && !abort.signal.aborted
  const clock = modelClock((edge, delta, physics) => {
    if (!current() || !scene) return
    const frame = scene.draw(edge, delta, physics, ctx.gaze?.())
    if (!current()) return
    const output = canvas.getContext('2d')
    if (!output) throw Error()
    ctx.publish(() => {
      published?.retire()
      if (canvas.width !== edge || canvas.height !== edge) canvas.width = canvas.height = edge
      else output.clearRect(0, 0, edge, edge)
      output.drawImage(frame, 0, 0, edge, edge)
      published = modelFrame(canvas, output, plan.regions)
      const active = published
      active.frame.project = name => current() && active === published ? scene?.project?.(name) : undefined
      return published.frame
    }, refreshMask)
    refreshMask = false
  }, () => fail('三维绘制失败，可重试或使用轻量显示。'))

  function dispose() {
    if (abort.signal.aborted) return
    published?.retire()
    clock.dispose()
    abort.abort()
    scene?.dispose()
    if (scene) resourceSnapshot(canvas, scene.stats())
    input?.release()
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
        scene.update(next.action, next.modelSettings, next.reduced)
        resourceSnapshot(canvas, scene.stats())
        // Static models may never draw again. Refresh even inside the normal
        // hit-map throttle when a pose, view, pixel ratio or size changes.
        refreshMask = true
        clock.refresh({ ...next, lightweight: next.modelSettings?.lightweight }, scene.animated)
      } catch { fail('模型动作或取景不可用，请重试。') }
    }
    return true
  }
  async function load() {
    ctx.notice('正在加载本地三维形象…')
    input = pool.acquire(packId + '/' + model.assetId,
      () => invoke<ArrayBuffer>('read_pack_model', { packId, assetId: model.assetId }))
    const [engine, bytes] = await Promise.all([loadEngine(), input.bytes])
    if (!current()) return
    const result = await engine.openScene(bytes, model, fail, abort.signal)
    if (!current()) { result.dispose(); return }
    scene = result
    ctx.notice('')
    update(settings)
  }
  // Native errors may carry paths. Only forward local rendering messages.
  void load().catch(error => fail(error instanceof Error && /^(当前|模型|三维|请按)/.test(error.message)
    ? error.message : '无法加载三维形象，请检查模型或 WebGL 2 支持后重试。'))
  return {
    dispose, update,
    gazeChanged() {
      // Moving scenes already sample on their bounded clock. Static avatars
      // need just one frame for a new direction, including a return to rest.
      if (current() && scene && model.type === 'vrm' && !scene.animated && !settings.reduced) {
        clock.refresh({ ...settings, lightweight: settings.modelSettings?.lightweight }, false)
      }
    },
  }
}
