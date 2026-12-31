import { interactionFor, interactionId } from '../appearance/interactions'
import { getFrame } from '../appearance/frame'
import { contentBounds } from '../appearance/atomic'

export type NapStage = 'sleep-enter' | 'sleep-deep' | 'sleep-call' | 'sleep-rise' | 'return'
export interface Nap {
  stage: NapStage
  painted: boolean
  due: number
}

export function napStage(stage: NapStage, now: number) {
  // The catalog gives the minimum presentation time. Allow a slow final
  // shard to arrive; an unavailable player must never permanently own input.
  const due = stage === 'sleep-deep' ? Infinity : now + (stage === 'return' ? 0 : interactionFor(stage)!.durationMs)
  return { nap: { stage, painted: false, due }, until: due + 900 }
}

export function nextNap(stage: NapStage, now: number) {
  if (stage === 'sleep-enter') return napStage('sleep-deep', now)
  if (stage === 'sleep-call') return napStage('sleep-rise', now)
  if (stage === 'sleep-rise') return napStage('return', now)
}

export const waking = (stage: NapStage) => stage !== 'sleep-enter' && stage !== 'sleep-deep'

export function napFrame(nap: Nap, turn: number, mapped: boolean,
  acknowledge: (turn: number, stage: NapStage) => void) {
  const { stage } = nap
  const resting = stage !== 'sleep-rise' && stage !== 'return'
  const pose = resting ? 'sleep' as const : 'idle' as const
  const action = mapped && stage !== 'return' ? interactionId(stage) : undefined
  return {
    pose, action: action ?? pose,
    sourceId: action ? 'builtin' : undefined,
    round: turn,
    paint(canvas: HTMLCanvasElement) {
      if (nap.painted || document.hidden || !canvas.isConnected) return
      const frame = getFrame(canvas)
      if (!frame || frame.placeholder) return
      const shown = frame.interaction
      if (shown && shown.request !== action) return
      if (shown && shown.selected === action && stage !== 'sleep-deep' && shown.final === false) return
      acknowledge(turn, stage)
    },
  }
}

// Decorations live outside the hit-tested bitmap. Follow the visible feet,
// using the same visible-content coordinates as the ledge foot marker.
export function alignNest(canvas: HTMLCanvasElement, nest: HTMLElement) {
  const frame = getFrame(canvas)
  if (!frame || frame.placeholder) return
  let pixels
  try { pixels = contentBounds(frame) } catch { return }
  if (!pixels) return
  const foot = frame.interaction?.markers?.find(marker => marker.id === 'foot')
  const x = pixels.x + pixels.width * (foot?.x ?? .5)
  const y = pixels.y + pixels.height * (foot?.y ?? 1)
  if (!(x > 0 && x < 1 && y > 0 && y <= 1)) return
  nest.style.left = x * 100 + '%'
  nest.style.top = y * 100 + '%'
  nest.style.width = Math.min(2 * x, 2 * (1 - x), pixels.width * 1.05) * 100 + '%'
  nest.style.height = Math.min(y, pixels.height * .32) * 100 + '%'
  return true
}
