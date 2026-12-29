import { displayOrder, type DisplayMode, type ModelSettings } from './model3d'
import type { Pack } from '../wardrobe/Preview'
import './displayOptions.css'

interface Props {
  pack: Pack
  settings?: ModelSettings
  change: (next: ModelSettings | undefined) => void
}

export function DisplayOptions({ pack, settings, change }: Props) {
  if (!pack.model) return null
  const { packId } = pack
  const mixed = pack.kinds.length > 0
  const current = settings?.packId === packId ? settings : undefined
  const mode = mixed ? current?.mode : undefined
  const preferred = displayOrder({ ...pack, candidates: pack.kinds, posterAvailable: pack.hasPoster }, packId)[0]
  const active = mode ?? preferred
  function update(selection?: DisplayMode, lightweight?: boolean) {
    const next: ModelSettings = { ...current, packId }
    if (selection) next.mode = selection
    else delete next.mode
    if (lightweight) next.lightweight = true
    else delete next.lightweight
    change(Object.keys(next).length > 1 ? next : undefined)
  }

  return <section className="display-options" aria-label="形象显示设置">
    {mixed ? <label>显示方式
      <select aria-label="显示方式" value={mode ?? 'auto'} onChange={event => {
        const value = event.target.value
        update(value === '2d' || value === '3d' ? value : undefined, current?.lightweight)
      }}>
        <option value="auto">跟随形象包（{preferred === '3d' ? '3D' : '2D'}）</option>
        <option value="2d">使用 2D</option>
        <option value="3d">使用 3D</option>
      </select>
    </label> : <strong>3D · {pack.model.type.toUpperCase()}</strong>}
    <label className="display-light">
      <input type="checkbox" checked={!!current?.lightweight} onChange={event => update(mode, event.target.checked)} />
      轻量显示
    </label>
    <p>{active === '2d' ? '当前选择 2D。轻量设置在使用 3D 时生效。' : '轻量显示会降低三维画面分辨率和帧率，暂停可选物理效果。'}</p>
  </section>
}
