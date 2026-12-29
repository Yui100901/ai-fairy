import { actionNames, type Action } from '../appearance/actions'
import type { ClipOverrides, ModelInfo, ModelSettings } from '../appearance/model3d'
import { clipLabel } from '../appearance/ClipAudition'

export function clipOptions(model: ModelInfo) {
  return model.animations.map((clip, index) => ({
    index, label: clipLabel(model, index), durationMs: Math.round(clip.duration * 1000),
  }))
}

export function mappingError(packId: string, model: ModelInfo | undefined, settings?: ModelSettings) {
  if (!settings?.clips) return
  if (!model || settings.packId !== packId) return '形象已更换，请恢复默认映射后重新选择动画。'
  for (const [key, clip] of Object.entries(settings.clips)) {
    if (!Object.hasOwn(actionNames, key)) return '存在未知标准动作，请恢复默认映射。'
    if (clip !== null && (!Number.isInteger(clip) || !model.animations[clip])) {
      return actionNames[key as Action] + '引用的动画已失效，请重新映射或恢复默认。'
    }
  }
}

export function setMapping(packId: string, settings?: ModelSettings, action?: Action, value?: number | null): ModelSettings | undefined {
  const { clips, ...rest } = settings?.packId === packId ? settings : { packId }
  const next: ClipOverrides = action ? { ...clips } : {}
  if (action) {
    if (value === undefined) delete next[action]
    else next[action] = value
  }
  if (Object.keys(next).length) return { ...rest, clips: next }
  return Object.keys(rest).length > 1 ? rest : undefined
}
