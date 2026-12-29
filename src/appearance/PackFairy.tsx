import { isTauri } from '@tauri-apps/api/core'
import type { ReactNode } from 'react'
import type { Builtin } from '../preview/model'
import { Fairy } from './Fairy'
import { packAdapter } from './packAdapter'
import { RenderSurface, type SurfaceProps } from './RenderSurface'
import type { VisualInput } from './renderer'

const registry = { pack: packAdapter }

interface FrameProps {
  packId: string
  action: string
  size: number
  plan?: VisualInput['plan']
  candidate?: number
  listen?: boolean
  onPaint?: SurfaceProps['onPaint']
  onNotice?: SurfaceProps['onNotice']
  fallback: ReactNode
}

export function PackFrame(props: FrameProps) {
  return <RenderSurface {...props} registry={registry} purpose="wardrobe" target="wardrobe"
    appearance="codex" pose="idle" />
}

export function PackFairy({ packId, action, petId, pose, size, onPaint }: {
  petId: Builtin; pose: VisualInput['pose']; size: number
  packId: string | null; action?: string; onPaint?: SurfaceProps['onPaint']
}) {
  const builtin = <Fairy petId={petId} pose={pose} size={size} onPaint={onPaint} />
  if (!packId || !isTauri()) return builtin
  return <RenderSurface registry={registry} purpose="preview" target="pack" appearance={petId}
    pose={pose} packId={packId} action={action} size={size} onPaint={onPaint} fallback={builtin} />
}
