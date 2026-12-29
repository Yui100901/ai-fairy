import type { ModelInfo, ModelSettings } from '../appearance/model3d'
import { mappingError } from '../studio/modelMappings'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function bounded(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

// The receiving host owns the new pack id. Never accept an author-supplied
// id or an audition-only playback override from view.json.
export function bindModel(packId: string, model: ModelInfo, hasFlat: boolean, raw: unknown): ModelSettings {
  const invalid = new Error('三维显示设置与本程序内嵌的模型不匹配。')
  if (!object(raw) || Object.keys(raw).some(key => !['mode', 'lightweight', 'view', 'clips'].includes(key))) {
    throw invalid
  }
  if (raw.mode !== undefined && (!hasFlat || (raw.mode !== '2d' && raw.mode !== '3d'))) throw invalid
  if (raw.lightweight !== undefined && typeof raw.lightweight !== 'boolean') throw invalid
  if (raw.view !== undefined) {
    const v = raw.view
    if (!object(v) || Object.keys(v).length !== 4 || !bounded(v.yaw, -180, 180) || !bounded(v.zoom, .25, 3) ||
      !bounded(v.x, -1, 1) || !bounded(v.y, -1, 1)) throw invalid
  }
  if (raw.clips !== undefined && !object(raw.clips)) throw invalid
  const settings = { ...raw, packId }
  const error = mappingError(packId, model, settings)
  if (error) throw new Error(error)
  return settings
}
