import { invoke } from '@tauri-apps/api/core'
import { startStage, type Presented } from '../stageSession'
import { compose, type Program } from './compose'

export interface Output {
  width: number
  height: number
  fps: number
  loop: boolean
  captions: boolean
}
export interface Session { id: string; url: string; origin?: number }

export function playhead(elapsed: number, duration: number, loop: boolean) {
  const ms = Math.max(0, Math.floor(elapsed))
  return loop ? ms % duration : ms < duration ? ms : undefined
}

async function encode(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob || !blob.size || blob.size > 4 * 1024 * 1024) throw Error()
  return new Uint8Array(await blob.arrayBuffer())
}

// One seek and at most one PNG in flight. Slow encoding skips old positions,
// never slows the clock or queues up frames for the next viewer.
export function startOutput(canvas: HTMLCanvasElement, program: Program, config: Output, live: Session | undefined,
  ready: () => void, finish: (error?: string) => void) {
  const images = program.cast.map(() => document.createElement('canvas'))
  let session: ReturnType<typeof startStage> | undefined
  let timer: number
  let frame: Presented | undefined
  let retired = false
  let first = true
  let origin = live?.origin
  function dispose() {
    if (retired) return
    retired = true
    window.clearTimeout(timer)
    session?.dispose()
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    for (const image of images) image.width = image.height = 0
  }
  function stop(reason?: string) {
    if (retired) return
    dispose()
    finish(reason)
  }
  async function tick() {
    if (retired) return
    const start = performance.now()
    origin ??= start
    if (live) live.origin = origin
    const ms = playhead(start - origin, program.score.duration, live ? config.loop : true)
    if (ms === undefined) return stop()
    try {
      if (session) await session.seek(ms, true)
      if (retired) return
      compose(canvas, program, images, ms, config.captions, frame)
      if (first) { first = false; ready() }
      if (live) {
        const png = await encode(canvas)
        if (retired) return
        await invoke('broadcast_frame', png, { headers: { 'x-fairy-id': live.id } })
      }
    } catch { return stop('无法合成或发布画面，请重新核对角色和素材。') }
    if (!retired) timer = window.setTimeout(() => void tick(),
      Math.max(0, Math.ceil(1000 / config.fps - (performance.now() - start))))
  }

  if (program.stage) {
    session = startStage(program.stage, program.tracks.map(i => images[i]!), next => {
      if (!frame) queueMicrotask(() => void tick())
      frame = next
    }, stop)
  } else queueMicrotask(() => void tick())
  return dispose
}
