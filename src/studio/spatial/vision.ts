import { useLayoutEffect, useRef, useState } from 'react'
import { actionNames } from '../../appearance/actions'
import { semanticId } from '../../appearance/hotspots'
import { autoView, type ModelTake } from '../../appearance/model3d'
import type { Scene } from '../../appearance/three'
import type { VisionCandidate, VisionFrame } from '../vision/client'

export const edge = 512
export const views = { front: '正面', left: '左侧', right: '右侧', back: '背面' }
export type SpatialView = keyof typeof views
// A VRM 1 model faces +Z. Its left (+X) faces the camera after a -90° turn.
export const angles = { front: 0, left: -90, right: 90, back: 180 }
export const directions = Object.keys(views) as SpatialView[]

interface Pose { view: SpatialView; clip: number | null; elapsedMs: number }
export interface SpatialCapture extends Pose { canvas: HTMLCanvasElement }
export interface SpatialHint extends Pose {
  partId: string
  shape: 'rect' | 'ellipse'
  x: number
  y: number
  width: number
  height: number
  note?: string
  uncertain?: boolean
}

export interface SpatialVision {
  revision: number
  frames: VisionFrame[]
  onApply: (items: VisionCandidate[]) => void
}

export interface VisionOptions {
  /** Original pet ID. Different pets may share the same pack and model. */
  visionOwner?: string | number
  /** Invalidate requests after changes elsewhere in the editor. */
  visionRevision?: string | number
  onVisionChange?: (session?: SpatialVision) => void
}

interface Render {
  scene: Scene
  packId: string
  take: ModelTake
  elapsedMs: number
}

export function drawPose({ scene, packId, take, elapsedMs }: Render, yaw: number) {
  scene.update('idle', { packId, view: { ...autoView, yaw } }, false, take)
  scene.seek?.({ elapsedMs })
  return scene.draw(edge, 0, false)
}

const emotions = { joy: '喜悦', curiosity: '好奇', affection: '亲近', surprise: '惊讶', embarrassment: '害羞' }

function project(items: VisionCandidate[], captured: Set<SpatialView>, action: string,
  clip: number | null, elapsedMs: number) {
  const hints: SpatialHint[] = []
  for (const item of items) {
    const { view, partId, shape, x, y, width, height, suggestion } = item
    if (view === 'flat' || !captured.has(view) || item.action !== action || item.frame !== elapsedMs
      || typeof partId !== 'string' || !semanticId.test(partId) || (shape !== 'ellipse' && shape !== 'rect')
      || ![x, y, width, height].every(Number.isFinite)
      || x < 0 || y < 0 || width < 1 / 256 || height < 1 / 256 || x + width > 1 || y + height > 1) continue
    const note = suggestion && [
      suggestion.action && actionNames[suggestion.action], suggestion.emotion && emotions[suggestion.emotion],
      suggestion.line && '「' + suggestion.line + '」',
    ].filter(Boolean).join(' · ')
    // Four views of the same parts may exceed the separate 64 binding limit.
    hints.push({ view, clip, elapsedMs, partId, shape, x, y, width, height, note, uncertain: item.uncertain })
  }
  return hints
}

interface Options extends VisionOptions, Render {
  enabled: boolean
  yaw: number
  clip: number | null
  draft: string
  fail: (message: string) => void
}

let serial = 0
const empty: SpatialHint[] = []

export function useSpatialVision({ scene, packId, take, elapsedMs, clip, yaw, enabled, draft, fail,
  visionRevision, visionOwner, onVisionChange }: Options) {
  const [projections, show] = useState(empty)
  // Changing the review angle or re-rendering with an inline callback should
  // not interrupt an existing review of the same four poses.
  const current = useRef({ yaw, onVisionChange })
  useLayoutEffect(() => { current.current = { yaw, onVisionChange } })
  const active = enabled && !!onVisionChange
  useLayoutEffect(() => {
    show(empty)
    if (!active) return
    const render = { scene, packId, take, elapsedMs }
    const action = clip === null ? 'idle' : 'clip-' + clip
    const captured = new Set<SpatialView>()
    let live = true
    function capture(view: SpatialView) {
      if (!live) throw new DOMException('画面已变更，请重新预览。', 'AbortError')
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = edge
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error()
      const original = current.current.yaw
      try {
        // Copy the raw GPU output synchronously, before another view can
        // overwrite it. Guides and the checkerboard live on separate layers.
        ctx.drawImage(drawPose(render, angles[view]), 0, 0)
      } finally {
        if (angles[view] !== original) {
          // The picker shares this camera with the preview.
          try { drawPose(render, original) } catch {
            live = false
            fail('无法恢复三维预览，请重新加载模型。')
            throw Error()
          }
        }
      }
      captured.add(view)
      return canvas
    }
    current.current.onVisionChange?.({
      revision: ++serial,
      frames: directions.map(view => ({ view, frame: elapsedMs, action, capture: () => capture(view) })),
      onApply(items) {
        if (live) show(project(items, captured, action, clip, elapsedMs))
      },
    })
    return () => {
      live = false
      current.current.onVisionChange?.(undefined)
    }
  }, [active, scene, packId, take, elapsedMs, clip, draft, visionRevision, visionOwner, fail])
  return { projections, clear: () => show(empty) }
}
