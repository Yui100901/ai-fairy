import { isTauri } from '@tauri-apps/api/core'
import type { ReactNode } from 'react'
import type { Builtin } from '../preview/model'
import { builtinAdapter } from './builtin'
import { packAdapter } from './packAdapter'
import { RenderSurface, type SurfaceProps } from './RenderSurface'
import type { VisualInput } from './renderer'

const registry = { pack: packAdapter, builtin: builtinAdapter }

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
  // Keep the same observed canvas when switching to the built-in. A hidden
  // failed source would lose intersection events and shadow its own fallback.
  return <RenderSurface registry={registry} purpose="preview" target="pack" appearance={petId}
    pose={pose} packId={packId && isTauri() ? packId : null} action={action} size={size} onPaint={onPaint} />
}
