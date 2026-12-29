import { useState } from 'react'
import type { ModelInfo, PlaybackSettings } from './model3d'
import './clipAudition.css'

export function clipLabel(model: ModelInfo, index: number) {
  const clip = model.animations[index]
  if (!clip) return '#' + index + ' · 片段不可用'
  return '#' + index + ' · ' + (clip.name.trim() || '未命名') + ' · ' + Number(clip.duration.toFixed(3)) + ' 秒'
}

interface Props {
  model: ModelInfo
  value: PlaybackSettings['previewClip']
  onChange: (value: PlaybackSettings['previewClip']) => void
}

// The select is a draft. Browsing clips should never start an animation.
// Mount once per preview target, keyed by the pack and its model asset.
export function ClipAudition({ model, value, onChange }: Props) {
  const [selected, setSelected] = useState(value ?? 0)
  return <section className="clip-audition" aria-label="模型片段预览">
    {model.animations.length ? <>
      <label>动画片段 · {model.animations.length} 个
        <select aria-label="动画片段" value={selected} onChange={event => setSelected(Number(event.target.value))}>
          {model.animations.map((_, index) => <option key={index} value={index}>{clipLabel(model, index)}</option>)}
        </select>
      </label>
      <div>
        <button type="button" disabled={value === selected || !model.animations[selected]}
          onClick={() => onChange(selected)}>点播片段</button>
        <button type="button" disabled={value === null} onClick={() => onChange(null)}>停止播放</button>
        <button type="button" disabled={value === undefined} onClick={() => onChange(undefined)}>恢复标准动作</button>
      </div>
      <p role="status">{value === undefined ? '跟随标准动作' : value === null ? '已停止，显示基础姿态'
        : '点播 #' + value} · 仅影响当前预览</p>
    </> : <p>无内嵌动画，可直接显示模型。</p>}
    {!!model.expressions.length && <p>表情 · {model.expressions.join('、')}</p>}
  </section>
}
