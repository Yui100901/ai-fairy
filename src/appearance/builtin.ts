import { animationClock, loading, released } from './diagnostics'
import { drawFairy } from './drawFairy'
import { canvasFrame } from './frame'
import type { Adapter } from './renderer'

const frameInterval = 1000 / 12

export const builtinAdapter: Adapter = {
  capabilities: { hit: true, share: true, motion: true },
  start({ canvas, appearance, pose, action, selection, size, dpr, reduced, current, publish, gaze }) {
    loading(canvas)
    const context = window.CanvasRenderingContext2D && canvas.getContext('2d')
    if (!context) throw new Error('无法初始化内置画布')
    const pixels = Math.max(1, Math.round(size * dpr))
    if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels
    const frame = canvasFrame(canvas, context)
    frame.flat = {}
    const started = performance.now()
    let timer: number | undefined
    const paint = () => {
      publish(() => {
        const elapsed = timer === undefined ? 0 : (performance.now() - started) / 1000
        drawFairy(context, { appearance, pose, size: pixels, gaze: gaze?.(),
          ...(selection.roll === undefined ? {} : { activity: action }) }, elapsed)
        return frame
      })
      // A failed synchronous draw can retire this generation inside publish.
      if (!reduced && current()) timer = window.setTimeout(paint, frameInterval)
    }
    paint()
    const stop = timer === undefined ? undefined : animationClock(canvas)
    return {
      dispose() {
        window.clearTimeout(timer)
        stop?.()
        released(canvas)
      },
    }
  },
}
