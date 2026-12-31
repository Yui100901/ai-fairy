import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { hitThreshold } from '../../appearance/frame'
import { hotspotAt, type Hotspot } from '../../appearance/hotspots'
import type { Candidate } from '../../appearance/pack'
import type { InstalledFrame } from './installedVision'
import { captureCell, loadCells, paintCell, type Cells, type InstalledMedia } from './installedMedia'

export interface FrameEvents {
  onFrames?: (frames: InstalledFrame[]) => void
  onHit?: (zone?: Hotspot) => void
}

// Keep just the displayed strip open. The caller keys this view by candidate.
// Repainting the same source frame after a draft edit is unnecessary.
export function useInstalledCanvas(media: InstalledMedia, asset: Candidate, frame: number,
  zones: readonly Hotspot[], events: FrameEvents) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const callbacks = useRef(events)
  const [loaded, set] = useState<{ index: number; cells?: Cells; failure?: string }>()
  const [paint, mark] = useState<{ frame: number; cells: Cells; failed?: boolean }>()
  const index = asset.kind === 'strip' ? Math.floor(frame / asset.perStrip) : 0
  const cells = loaded?.index === index ? loaded.cells : undefined
  const ready = !!cells && cells === paint?.cells && paint.frame === frame && !paint.failed
  const problem = loaded?.index === index ? loaded.failure ||
    (paint?.cells === cells && paint?.failed ? '原画尺寸或帧编号无效。' : undefined) : undefined
  useLayoutEffect(() => { callbacks.current = events })
  useLayoutEffect(() => {
    let active = true
    let owned: Cells | undefined
    set(undefined)
    mark(undefined)
    void loadCells(media, asset, index, () => active).then(result => {
      if (!active) return result.bitmap.close()
      owned = result
      set({ index, cells: result })
    }).catch(() => {
      if (active) set({ index, failure: '读取原画失败，请检查素材或重新加载。' })
    })
    return () => { active = false; owned?.bitmap.close() }
  }, [media, asset, index])
  useLayoutEffect(() => {
    if (!cells || !canvasRef.current) return
    try {
      const canvas = paintCell(canvasRef.current, cells, frame)
      // Magnify small pixel art for hand editing without changing raw pixels.
      const scale = Math.max(1, 240 / Math.max(canvas.width, canvas.height))
      canvas.style.width = scale > 1 ? Math.round(canvas.width * scale) + 'px' : ''
      mark({ frame, cells })
    } catch { mark({ frame, cells, failed: true }) }
  }, [cells, frame])

  // Capture on request, straight from the authorized decoder. The preview
  // canvas, editing outlines, desktop and pointer are never a capture source.
  const enabled = !!events.onFrames
  useLayoutEffect(() => {
    if (!ready || !cells || !enabled) return
    let active = true
    const { action, first, last } = media
    const frames = [...new Set([frame, first, Math.floor((first + last) / 2), last])]
    callbacks.current.onFrames?.(frames.map(n => ({
      action, frame: n, view: 'flat', frameScoped: media.frameScoped,
      capture: () => captureCell(media, asset, cells, n, () => active),
    })))
    return () => { active = false; callbacks.current.onFrames?.([]) }
  }, [enabled, media, asset, cells, ready, frame])

  const start = useRef<{ x: number; y: number; pointer: number }>(undefined)
  useLayoutEffect(() => () => {
    start.current = undefined
    callbacks.current.onHit?.()
  }, [media, asset, frame])
  function onPointerDownCapture(e: PointerEvent) {
    if (ready && e.target === canvasRef.current && e.isPrimary && !e.button)
      start.current = { x: e.clientX, y: e.clientY, pointer: e.pointerId }
  }
  function onPointerUpCapture(e: PointerEvent) {
    const canvas = canvasRef.current, origin = start.current
    if (!canvas || !origin || origin.pointer !== e.pointerId) return
    start.current = undefined
    if (!ready || e.target !== canvas || Math.hypot(origin.x - e.clientX, origin.y - e.clientY) > 3) return
    const bounds = canvas.getBoundingClientRect()
    const x = (e.clientX - bounds.left) / bounds.width, y = (e.clientY - bounds.top) / bounds.height
    let hit: Hotspot | undefined
    if (x >= 0 && y >= 0 && x < 1 && y < 1) {
      try {
        const alpha = canvas.getContext('2d')?.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data[3]
        if ((alpha ?? 0) >= hitThreshold) hit = hotspotAt(zones, x, y, media.action, frame)
      } catch { /* An unreadable frame cannot authorize a local hit. */ }
    }
    callbacks.current.onHit?.(hit)
  }
  return { canvasRef, ready, problem, onPointerDownCapture, onPointerUpCapture }
}
