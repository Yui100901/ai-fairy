import { autoView, type ModelInfo, type ModelSettings, type ModelView } from './model3d'
import './modelView.css'

interface Props {
  model: ModelInfo
  packId: string
  settings?: ModelSettings
  onChange: (next: ModelSettings | undefined) => void
}

const ranges = [
  ['yaw', '水平朝向', -180, 180, 1],
  ['zoom', '画面缩放', 0.25, 3, 0.01],
  ['x', '左右偏移', -1, 1, 0.01],
  ['y', '上下偏移', -1, 1, 0.01],
] as const

export function ModelViewControls({ model, packId, settings, onChange }: Props) {
  const current = settings?.packId === packId ? settings : undefined
  const view = current?.view ?? model.view
  function change(next?: ModelView) {
    const { view: previous, ...rest } = current ?? { packId }
    if (next) onChange({ ...rest, view: next })
    else if (previous) onChange(Object.keys(rest).length > 1 ? rest : undefined)
  }
  return <section className="model-view" aria-label="三维取景">
    <strong>三维取景 · {current?.view ? '自定义' : '跟随形象'}</strong>
    <p>只调整画面内的模型。向右或向下偏移为正，桌面窗口大小和位置保持不变。</p>
    {ranges.map(([key, label, min, max, step]) => {
      const formatted = key === 'yaw' ? view.yaw + '°' : Math.round(view[key] * 100) + '%'
      return <label key={key}>
        <span>{label}</span>
        <input type="range" min={min} max={max} step={step} aria-label={label}
          value={view[key]} aria-valuetext={formatted}
          onChange={event => change({ ...view, [key]: event.target.valueAsNumber })} />
        <span>{formatted}</span>
      </label>
    })}
    <div>
      <button type="button" onClick={() => change({ ...autoView })}>恢复自动取景</button>
      <button type="button" disabled={!current?.view} onClick={() => change()}>跟随形象取景</button>
    </div>
  </section>
}
