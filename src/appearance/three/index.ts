import { WebGLRenderer } from 'three'
import type { Action, Gaze } from '../actions'
import type { resourceSnapshot } from '../diagnostics'
import type { ModelInfo, ModelSample, ModelTake, OpeningView, PlaybackSettings } from '../model3d'
import type { SpatialScene } from '../spatial'
import { loadGlb } from './load'
import { resources, stage } from './stage'

export interface Scene {
  readonly animated: boolean
  readonly checkAlpha?: boolean
  readonly spatial?: SpatialScene
  project?(name: string): { x: number; y: number } | undefined
  update(action: Action, settings?: PlaybackSettings, reduced?: boolean, take?: ModelTake): void
  seek?(sample: ModelSample): void
  draw(edge: number, deltaSeconds: number, physics?: boolean, gaze?: Gaze): HTMLCanvasElement
  stats(): Parameters<typeof resourceSnapshot>[1]
  dispose(): void
}

export async function openScene(bytes: ArrayBuffer, model: ModelInfo, lost: (reason: string) => void,
  signal?: AbortSignal, opening?: OpeningView): Promise<Scene> {
  if (model.type !== 'glb' && model.type !== 'vrm') throw new Error('当前渲染器不支持此模型类型。')
  const { gltf, close, avatar } = await loadGlb(bytes, signal, model.type)
  const assets = resources(gltf)
  const canvas = document.createElement('canvas')
  const reason = '三维画布已失去 WebGL 2 上下文，可手动重试。'
  let context: WebGL2RenderingContext | null = null
  let renderer: WebGLRenderer | undefined
  let subject: ReturnType<typeof stage> | undefined
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    canvas.removeEventListener('webglcontextlost', onLost)
    signal?.removeEventListener('abort', dispose)
    subject?.dispose()
    assets.dispose()
    close()
    renderer?.dispose()
    if (context && !context.isContextLost()) context.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.width = canvas.height = 1
  }
  function onLost() {
    if (disposed) return
    dispose()
    lost(reason)
  }
  try {
    if (signal?.aborted) throw new DOMException('模型加载已取消', 'AbortError')
    const settings = opening === 'inspect' ? undefined : opening?.()
    const scene = subject = stage(gltf, model, avatar, opening === 'inspect' ? 'inspect' : settings?.view)
    const gl = context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })
    if (!gl) throw new Error('当前环境无法创建 WebGL 2 画布。')
    const gpu = renderer = new WebGLRenderer({ canvas, context: gl, alpha: true })
    gpu.debug.onShaderError = () => { throw new Error('三维画布无法绘制此材质。') }
    gpu.setClearColor(0x000000, 0)
    canvas.addEventListener('webglcontextlost', onLost)
    signal?.addEventListener('abort', dispose, { once: true })
    scene.update('idle', settings?.view && { packId: settings.packId, view: settings.view })
    return {
      checkAlpha: assets.checkAlpha,
      project: name => disposed ? undefined : scene.project(name),
      get spatial() { return disposed ? undefined : scene.spatial },
      get animated() { return !disposed && scene.animated },
      seek(sample) { if (!disposed) scene.seek(sample) },
      update(action, settings, reduced, take) {
        if (!disposed) scene.update(action, settings, reduced, take)
      },
      draw(edge, deltaSeconds, physics = true, gaze) {
        if (disposed || gl.isContextLost()) throw new Error(reason)
        if (canvas.width !== edge || canvas.height !== edge) gpu.setSize(edge, edge, false)
        scene.advance(deltaSeconds, physics, gaze)
        gpu.render(scene.world, scene.camera)
        if (gl.isContextLost()) throw new Error(reason)
        // The host copies this immediately. Do not preserve an extra GPU buffer.
        return canvas
      },
      stats() {
        const live = disposed ? 0 : 1
        const moving = Number(!disposed && scene.animated)
        return {
          scenes: live, contexts: live, animations: moving, clocks: moving,
          geometries: assets.geometries * live, textures: assets.textures * live,
          estimatedBytes: assets.estimatedBytes * live, cachedBytes: 0,
        }
      },
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
