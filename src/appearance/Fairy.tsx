import { builtinAdapter } from './builtin'
import type { FairyProps } from './drawFairy'
import { RenderSurface } from './RenderSurface'

const registry = { builtin: builtinAdapter }

// The remaining callers still use petId for the built-in look only.
export function Fairy({ petId, pose, size, onPaint }: FairyProps & {
  onPaint?: (canvas: HTMLCanvasElement) => void
}) {
  return <RenderSurface registry={registry} appearance={petId} pose={pose} size={size}
    target="builtin" purpose="preview" onPaint={onPaint} />
}
