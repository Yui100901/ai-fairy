import { actionPose } from '../appearance/actions'
import { contentBounds, projectContact } from '../appearance/atomic'
import { loading, released, resourceSnapshot } from '../appearance/diagnostics'
import { setFrame, type RenderFrame } from '../appearance/frame'
import { modelContact } from '../appearance/model3d'
import { modelQuality } from '../appearance/modelBudget'
import { loadModel } from '../appearance/modelPlayer'
import { paintFrame } from '../appearance/renderer'
import { readStrip } from '../appearance/strips'
import type { Scene } from '../appearance/three'
import { cueAt, type Cue, type Part, type Point } from './stagePlan'

export interface PoseSample {
  slot: number
  kind: Cue['media']['kind']
  action: string
  sourceMs: number
  frame?: number
}

type Sheet = NonNullable<Awaited<ReturnType<typeof readStrip>>> & { assetId: number; index: number }

// An actor owns one mutable pose, one offscreen buffer and at most one
// decoded sheet. A second actor can share input bytes, never pose or mixer.
export function stageTrack(part: Part, output: HTMLCanvasElement, signal: AbortSignal, fail: (reason: string) => void) {
  const buffer = document.createElement('canvas')
  const edge = modelQuality({ size: 156, dpr: window.devicePixelRatio || 1, action: 'playing',
    reduced: false, lightweight: part.settings?.lightweight }, 0).edge
  let sheet: Sheet | undefined
  let scene: Scene | undefined
  let cue: Cue | undefined
  let image: RenderFrame | undefined
  let lastFrame: number | undefined
  loading(output)
  signal.addEventListener('abort', () => {
    sheet?.bitmap.close()
    scene?.dispose()
    image = sheet = scene = undefined
    buffer.width = buffer.height = 0
    output.width = output.height = 0
    setFrame(output, null, false)
    released(output)
  }, { once: true })

  return async function sample(ms: number) {
    signal.throwIfAborted()
    const target = cueAt(part, ms)
    const { media, action } = target.cue
    if (media.kind === 'strip') {
      const { asset } = media
      const index = Math.floor(target.frame! / asset.perStrip)
      if (!sheet || sheet.assetId !== asset.assetId || sheet.index !== index) {
        const next = await readStrip(part.packId, asset, index, () => !signal.aborted, part.catalogRevision)
        if (!next) throw Error('精灵图分片无法读取，交接已停止。')
        if (signal.aborted) { next.bitmap.close(); signal.throwIfAborted() }
        sheet?.bitmap.close()
        sheet = { ...next, index, assetId: asset.assetId }
      }
      if (!image || target.cue !== cue || lastFrame !== target.frame) {
        image = paintFrame(buffer, edge, sheet.bitmap, sheet.frames, target.frame! % asset.perStrip)
        lastFrame = target.frame
      }
    } else {
      if (!scene) {
        scene = await loadModel(part.packId, media.model, media.take.revision, fail, signal, () => part.settings)
        if (signal.aborted) { scene.dispose(); signal.throwIfAborted() }
        resourceSnapshot(output, { ...scene.stats(), clocks: 0, animations: 0 })
      }
      if (target.cue !== cue) scene.update(actionPose(action), part.settings, false, media.take)
      if (!scene.seek) throw Error('模型不支持时间定位。')
      scene.seek({ elapsedMs: target.elapsedMs, timing: target.cue.timing })
      // Copy before yielding. WebGL's default framebuffer is not preserved.
      image = paintFrame(buffer, edge, scene.draw(edge, 0, false))
    }
    cue = target.cue
    const frame = image
    const sample: PoseSample = { slot: part.slot, kind: media.kind, action, frame: target.frame, sourceMs: target.sourceMs }
    return {
      cue,
      sample,
      point(id: string): Point {
        let result: Point | undefined
        if (media.kind === 'strip') {
          const bounds = contentBounds(frame)
          if (bounds) result = projectContact(media.asset, id, bounds)
        } else {
          const joint = modelContact(media.take, action, id)
          if (joint) result = scene?.project?.(joint)
        }
        if (!result || !(result.x >= 0 && result.x <= 1 && result.y >= 0 && result.y <= 1)) {
          throw Error('第 ' + (part.slot + 1) + ' 只的接点已不可见，交接已停止。')
        }
        return result
      },
      commit() {
        if (signal.aborted) return
        if (output.width !== edge || output.height !== edge) output.width = output.height = edge
        frame.copyTo(output)
        setFrame(output, frame, false)
      },
    }
  }
}
