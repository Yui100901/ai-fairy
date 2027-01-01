import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { applyPeek, setOpeningGrip, peekGeometry, peekMask, visibleHand } from './peekGeometry'
import { getFrame, observeFrameGeometry, type RenderFrame } from '../appearance/frame'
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
  width?: number, { size, left }: Box = { size: 1, left: 0 }, opening?: Side) {
  useLayoutEffect(() => {
    const element = root.current
    const edge = side ?? opening
    if (!element || !edge) return
    let previous: HTMLCanvasElement | null = null
    const align = () => {
      const canvas = element.querySelector('canvas')
      if (previous && previous !== canvas) applyPeek(previous)
      previous = canvas
      const frame = canvas && getFrame(canvas)
      // Keep the exact crop until the visible peek is replaced or cleared.
      if (!side && frame?.interaction?.request !== interactionId('edge-peek', edge)) {
        if (canvas) applyPeek(canvas)
        element.style.removeProperty('--peek-offset')
        return
      }
      const layout = peekGeometry(edge, frame)
      if (canvas) applyPeek(canvas, layout)
      const x = width === undefined ? (edge === 'right' ? 100 : -100) * layout.inset + '%' :
        offset(edge, width, { size, left }, layout.inset) + 'px'
      element.style.setProperty('--peek-offset', x)
    }
    align()
    const stop = observeFrameGeometry(element, align)
    return () => {
      stop()
      element.style.removeProperty('--peek-offset')
      if (previous) applyPeek(previous)
    }
  }, [root, side, width, size, left, opening])
}

function fitShift(delta: number, before: number, after: number) {
  return Math.max(-Math.floor(Math.max(0, before)), Math.min(Math.floor(Math.max(0, after)), Math.round(delta)))
}

// Keep the same marked hand at its exposed position while the edge-show
// frames play. Only the stage moves. Its normal alpha mask, pointer checks
// and capture policy continue to follow the pixels actually displayed.
export function useEdgeHand(root: RefObject<HTMLElement | null>, side: Side | undefined,
  width: number, { size, left }: Box, revision: string) {
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !side) return
    let held: { canvas: HTMLCanvasElement; catalog?: number; id: string; x: number; y: number } | undefined
    const clear = () => {
      if (held) setOpeningGrip(held.canvas)
      held = undefined
      element.style.removeProperty('--edge-hand')
    }
    const align = () => {
      const canvas = element.querySelector('canvas')
      if (!canvas || (held && canvas !== held.canvas)) return clear()
      const frame = getFrame(canvas)
      // Expiry or invalidation ends the alignment even if a late load succeeds.
      if (!frame) return clear()
      const cue = frame.interaction
      if (!cue || cue.selected !== cue.request) return clear()
      const catalog = frame.flat?.catalogRevision
      if (cue.request === interactionId('edge-peek', side)) {
        const layout = peekMask(canvas)
        const hand = layout && visibleHand(frame, side, undefined, layout.clip)
        if (!hand) return clear()
        const shift = offset(side, width, { size, left }, layout.inset)
        held = { canvas, catalog, id: hand.id, x: shift + size * hand.x, y: size * hand.y }
        element.style.setProperty('--edge-hand', shift + 'px 0px')
        return
      }
      if (!held || catalog !== held.catalog || cue.request !== interactionId('edge-show', side)) return clear()
      const hand = visibleHand(frame, side, held.id)
      if (!hand) return clear()
      // Leave the whole new drawing visible, even when a larger frame
      // cannot reach the old contact without clipping another body part.
      setOpeningGrip(canvas, frame, hand)
      const b = hand.bounds
      const dx = fitShift(held.x - size * hand.x, left + size * b.x, width - left - size * (b.x + b.width))
      const dy = fitShift(held.y - size * hand.y, size * b.y, size * (1 - b.y - b.height))
      element.style.setProperty('--edge-hand', dx + 'px ' + dy + 'px')
    }
    align()
    const stop = observeFrameGeometry(element, align)
    return () => { stop(); clear() }
  }, [root, side, width, size, left, revision])
}
