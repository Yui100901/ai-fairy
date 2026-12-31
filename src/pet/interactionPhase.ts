import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { applyPeek, peekGeometry } from './peekGeometry'
import { getFrame, type RenderFrame } from '../appearance/frame'
import { interactionFor, interactionId, type InteractionId } from '../appearance/interactions'

type Side = 'left' | 'right'
type Cue = { action: InteractionId; round: number }

// Only transitions use the catalog clock. The settled pose lasts until a
// real proximity/docking change; a drag or replacement invalidates the timer.
export function useEdgeStage(side: Side | undefined, collapsed: boolean) {
  const session = useRef({ side, round: 1 })
  const [cue, set] = useState<Cue>()
  useLayoutEffect(() => {
    if (session.current.side !== side) session.current = { side, round: session.current.round + 1 }
    if (!side) { set(undefined); return }
    const { round } = session.current
    const action = interactionId(collapsed ? 'edge-hide' : 'edge-show', side)
    set({ action, round })
    const timer = window.setTimeout(() => {
      set(collapsed ? { action: interactionId('edge-peek', side), round } : undefined)
    }, interactionFor(action)!.durationMs)
    return () => window.clearTimeout(timer)
  }, [side, collapsed])
  return side && session.current.side === side ? cue : undefined
}

interface Box { size: number; left: number }

function offset(side: Side, width: number, { size, left }: Box, inset: number) {
  const right = side === 'right'
  const margin = right ? width - left - size : left
  return (right ? 1 : -1) * Math.max(0, Math.floor(margin + inset * size))
}

export function peekOffset(side: Side, width: number, box: Box, frame?: RenderFrame | null) {
  return offset(side, width, box, peekGeometry(side, frame).inset)
}

// Desktop viewports include margins outside the canvas, preview viewports
// match the canvas and may be fluid. Both use the same projected crop.
export function usePeekOffset(root: RefObject<HTMLElement | null>, side: Side | undefined,
  width?: number, { size, left }: Box = { size: 1, left: 0 }) {
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !side) return
    let previous: HTMLCanvasElement | null = null
    const align = () => {
      const canvas = element.querySelector('canvas')
      if (previous && previous !== canvas) applyPeek(previous)
      previous = canvas
      const layout = peekGeometry(side, canvas && getFrame(canvas))
      if (canvas) applyPeek(canvas, layout)
      const x = width === undefined ? (side === 'right' ? 100 : -100) * layout.inset + '%' :
        offset(side, width, { size, left }, layout.inset) + 'px'
      element.style.setProperty('--peek-offset', x)
    }
    align()
    element.addEventListener('fairy-frame-ready', align)
    return () => {
      element.removeEventListener('fairy-frame-ready', align)
      element.style.removeProperty('--peek-offset')
      if (previous) applyPeek(previous)
    }
  }, [root, side, width, size, left])
}
