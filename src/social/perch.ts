import { contentBounds } from '../appearance/atomic'
import type { RenderFrame } from '../appearance/frame'
import { displayOrder, modelChoices } from '../appearance/model3d'
import type { Plan } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { bodyBox } from './model'

export type Edge = 'top' | 'bottom'
export type PerchAction = 'sit' | 'stand' | 'leave' | 'left' | 'right' | 'stop'
export interface Support {
  edge: Edge
  pose: 'sit' | 'stand'
  anchor: number
  blocked?: boolean
  walkBlocked?: boolean
}
export const seat = 'interaction:ledge-sit'
export const seatedRatio = .72

// Sample the actual idle silhouette once. The same rectangle stays in force
// while switching poses or waiting for the first frame of another clip.
export function perchBody(frame: RenderFrame, size: number, left: number, top: number) {
  const pixels = contentBounds(frame)
  return pixels ? [left + pixels.x * size, top + pixels.y * size, pixels.width * size, pixels.height * size]
    : bodyBox(frame, size, left, top)
}

export function seatChoice(visual: Visual, plan?: Plan) {
  const missing = { anchor: 1, note: '缺少坐姿，使用站姿' }
  if (!visual.packId || !plan) return missing
  const mode = displayOrder(plan, visual.packId, visual.modelSettings ?? undefined)[0]
  if (mode === '3d' && plan.model && plan.modelBinding) {
    const pose = modelChoices(plan.model, plan.modelBinding, visual.modelSettings ?? undefined)
    if (!pose || pose.action !== seat) return missing
    return { anchor: seatedRatio, note: pose.clips.some(c => c.cut.markers.some(m => m.id === 'sit'))
      ? '按模型接点对齐' : '未标臀部，按比例试坐' }
  }
  if (mode !== '2d' || plan.resolvedAction !== seat) return missing
  const y = plan.candidates[0]?.cut?.markers.find(m => m.id === 'sit')?.y
  return y !== undefined && y > 0 && y < 1 ? { anchor: y, note: '' }
    : { anchor: seatedRatio, note: '未标臀部，按比例试坐' }
}

export function perchHint(target?: Edge | 'none') {
  return target === 'top' ? '轻放到窗口上沿' : target === 'bottom' ? '轻放到窗口下沿' :
    target === 'none' ? '附近没有可用窗沿' : ''
}

export function walkingHint(direction: 'left' | 'right', mapped: boolean, frame?: RenderFrame) {
  const label = direction === 'left' ? '← 左行' : '右行 →'
  const shown = frame?.interaction
  const action = 'interaction:ledge-walk-' + direction
  if (!mapped) return label + ' · 通用动作'
  if (!shown || frame.placeholder || shown.request !== action) return label
  if (shown.media.includes('静态')) return label + ' · 静态替代'
  return shown.selected === action ? label : label + ' · 通用步态'
}
