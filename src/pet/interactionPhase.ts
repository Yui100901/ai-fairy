import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { applyPeek, overHand, peekGeometry, peekMask, setOpeningGrip, visibleHand, type VisibleHand } from './peekGeometry'
import { frameAlpha, getFrame, observeFrameGeometry, type RenderFrame } from '../appearance/frame'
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

// Keep only a local observation while docked. Nothing here captures the
// pointer or changes how a button press is routed.
function watchPointer(root: HTMLElement) {
  let point: { x: number; y: number } | undefined
  const reset = () => { point = undefined }
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.isPrimary)
      point = { x: event.clientX, y: event.clientY }
  }
  const out = (event: PointerEvent) => {
    if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) reset()
  }
  const controller = new AbortController()
  const options = { capture: true, passive: true, signal: controller.signal }
  root.addEventListener('pointerover', move, options)
  root.addEventListener('pointermove', move, options)
  root.addEventListener('pointerout', out, options)
  root.addEventListener('pointercancel', reset, options)
  window.addEventListener('blur', reset, options)
  document.addEventListener('visibilitychange', reset, options)
  return { position: () => point, stop: () => controller.abort() }
}

// Keep the same marked hand at its exposed position while the edge-show
// frames play. Only the stage moves. Its normal alpha mask, pointer checks
// and capture policy continue to follow the pixels actually displayed.
export function useEdgeHand(root: RefObject<HTMLElement | null>, side: Side | undefined,
  width: number, { size, left }: Box, revision: string) {
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !side) return
    const pointer = watchPointer(element)
    let held: { canvas: HTMLCanvasElement; catalog?: number; id: string; x: number; y: number } | undefined
    let anchor: { x: number; y: number; progress: number; released?: boolean } | undefined
    let guarded: RenderFrame['flat']
    const unguard = () => {
      if (guarded) delete guarded.keepHand
      guarded = undefined
    }
    const clear = () => {
      if (held) setOpeningGrip(held.canvas)
      unguard()
      held = anchor = undefined
      element.style.removeProperty('--edge-hand')
    }
    const fit = (x: number, y: number, b: RenderFrame['rect']) => ({
      x: fitShift(x, left + size * b.x, width - left - size * (b.x + b.width)),
      y: fitShift(y, size * b.y, size * (1 - b.y - b.height)),
    })
    const translate = ({ x, y }: { x: number; y: number }) =>
      element.style.setProperty('--edge-hand', x + 'px ' + y + 'px')
    const align = () => {
      unguard()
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
      if (!held || catalog !== held.catalog || cue.request !== interactionId('edge-show', side) ||
        frame.placeholder || !frame.flat || cue.reason) return clear()
      const target = held
      const progress = frame.flat.revealProgress
      // After losing the contact the same normalized point can cross an
      // unrelated sleeve or the face. Do not acquire it again mid-strip.
      const hand = !anchor?.released && visibleHand(frame, side, target.id)
      if (!hand) {
        // An opening marker often describes only the first cell. Release
        // the translation over the remaining authored cells, never the mask.
        if (!anchor || progress === undefined || progress <= anchor.progress || progress > 1 ||
          !cue.markers?.some(m => m.id === target.id)) return clear()
        let bounds: RenderFrame['rect'] | undefined
        try { bounds = frameAlpha(frame)?.bounds } catch { return clear() }
        if (!bounds) return clear()
        anchor.released = true
        setOpeningGrip(canvas)
        const remaining = (1 - progress) / (1 - anchor.progress)
        return translate(fit(anchor.x * remaining, anchor.y * remaining, bounds))
      }
      // Leave the whole new drawing visible, even when a larger frame
      // cannot reach the old contact without clipping another body part.
      setOpeningGrip(canvas, frame, hand)
      const project = (p: VisibleHand) => fit(target.x - size * p.x, target.y - size * p.y, p.bounds)
      const shift = project(hand)
      translate(shift)
      if (progress === undefined || progress >= 1) return
      anchor = { ...shift, progress }
      guarded = frame.flat
      guarded.keepHand = sample => {
        const point = pointer.position()
        if (!point || document.hidden || getFrame(canvas) !== frame) return false
        const box = canvas.getBoundingClientRect()
        const u = (point.x - box.left) / box.width, v = (point.y - box.top) / box.height
        if (!overHand(hand, u, v)) return false
        try {
          const candidate = sample()
          const pixels = frameAlpha(candidate)
          if (!pixels?.bounds) return false
          const next = visibleHand(candidate, side, target.id, undefined, pixels)
          if (!next) return true
          const delta = project(next)
          return !overHand(next, u + (shift.x - delta.x) / size, v + (shift.y - delta.y) / size)
        } catch { return false }
      }
    }
    align()
    const stop = observeFrameGeometry(element, align)
    return () => { stop(); pointer.stop(); clear() }
  }, [root, side, width, size, left, revision])
}
