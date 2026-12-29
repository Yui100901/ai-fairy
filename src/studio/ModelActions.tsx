import { useState } from 'react'
import { ClipAudition, clipLabel } from '../appearance/ClipAudition'
import { actionNames, type Action } from '../appearance/actions'
import { modelClip, type ModelInfo, type ModelSettings } from '../appearance/model3d'
import { clipOptions, mappingError, setMapping } from './modelMappings'

export interface ActionPreview {
  action: Action
  previewClip?: number | null
}

interface Props {
  model: ModelInfo
  packId: string
  settings?: ModelSettings
  change: (settings?: ModelSettings) => void
  preview: ActionPreview
  play: (state: ActionPreview) => void
}

export function ModelActions({ model, packId, settings, change, preview, play }: Props) {
  const [action, select] = useState<Action>('idle')
  const overrides = settings?.packId === packId ? settings.clips : undefined
  const value = overrides?.[action]
  const resolved = modelClip(model, action, overrides)
  const invalid = mappingError(packId, model, settings)
  const active = preview.action === action && preview.previewClip === undefined
  return <section aria-label="模型动作映射">
    <ClipAudition model={model} value={preview.previewClip}
      onChange={previewClip => play({ action: previewClip === undefined ? action : 'idle', previewClip })} />
    {invalid && <p role="alert">{invalid}</p>}
    {!!model.animations.length && <>
      <div className="fs-fields">
        <label>标准动作<select aria-label="标准动作" value={action}
          onChange={event => select(event.target.value as Action)}>
          {Object.entries(actionNames).map(([key, label]) =>
            <option key={key} value={key}>{label}{overrides?.[key as Action] !== undefined ? ' · 已调整' : ''}</option>)}
        </select></label>
        <label>对应片段<select aria-label="对应片段" value={value === null ? 'clear' : value ?? 'inherit'}
          onChange={event => {
            const id = event.target.value
            change(setMapping(packId, settings, action, id === 'inherit' ? undefined : id === 'clear' ? null : Number(id)))
          }}>
          <option value="inherit">跟随形象</option>
          <option value="clear">清除此动作的直接映射</option>
          {value != null && !model.animations[value] && <option value={value} disabled>原片段已失效</option>}
          {clipOptions(model).map(clip => <option key={clip.index} value={clip.index}>{clip.label}</option>)}
        </select></label>
      </div>
      <p>{actionNames[action]} · {resolved === undefined ? '基础姿态' : clipLabel(model, resolved)}</p>
      <p>清除后依次尝试同类动作、待机和基础姿态。跟随形象会重新使用作者映射。</p>
      <div className="fs-row">
        <button type="button" aria-pressed={active} onClick={() => play({ action })}>预览标准动作</button>
      </div>
    </>}
    {settings?.clips && <button type="button" onClick={() => {
      change(setMapping(packId, settings))
      play({ action: 'idle' })
    }}>恢复全部默认映射</button>}
  </section>
}
