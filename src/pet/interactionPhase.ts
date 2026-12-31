import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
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

// Use the actual projected area, including the letterbox and the free
// window margins. With no safe head region keep the complete image visible.
export function peekOffset(side: Side, width: number, { size, left }: Box, frame?: RenderFrame | null) {
  const right = side === 'right'
  const margin = right ? width - left - size : left
  const bound = (fraction: number) => (right ? 1 : -1) * Math.max(0, Math.floor(margin + fraction * size))
  if (!frame || frame.placeholder) return bound(0)
  const { rect, regions } = frame
  const heads = regions.filter(r => r.id === 'head')
  if (!heads.length || heads.some(r => !(r.x >= 0 && r.width > 0 && r.x + r.width <= 1))) return bound(0)
  // Never crop past the most exposed head. Leave room for outline and grip.
  const free = Math.min(...heads.map(r => right
    ? 1 - rect.x - rect.width * (r.x + r.width)
    : rect.x + rect.width * r.x))
  return bound(Number.isFinite(free) ? Math.min(.44, Math.max(0, free - .06)) : 0)
}

export function usePeekOffset(root: RefObject<HTMLElement | null>, side: Side | undefined,
  width: number, { size, left }: Box) {
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !side) return
    const align = () => {
      const canvas = element.querySelector('canvas')
      const x = peekOffset(side, width, { size, left }, canvas && getFrame(canvas))
      element.style.setProperty('--peek-offset', x + 'px')
    }
    align()
    element.addEventListener('fairy-frame-ready', align)
    return () => {
      element.removeEventListener('fairy-frame-ready', align)
      element.style.removeProperty('--peek-offset')
    }
  }, [root, side, width, size, left])
}
