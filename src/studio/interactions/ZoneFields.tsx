import { useState } from 'react'
import { semanticId, type Hotspot } from '../../appearance/hotspots'
import { partById, standardParts } from './parts'
import { sources, uses, type ZoneNote } from './zoneDraft'

export interface CopyTargets {
  targets?: readonly { id: string; name: string }[]
  onCopy?: (zone: Hotspot, note: ZoneNote, action: string) => void
}
interface Props extends CopyTargets {
  zone: Hotspot
  note: ZoneNote
  frame: number
  first: number
  last: number
  problem?: string
  update: (patch: Partial<Hotspot>, note?: Partial<ZoneNote>) => void
  remove: () => void
  duplicate: () => void
  full: boolean
}

export function ZoneFields({ zone, note, frame, first, last, problem,
  update, remove, duplicate, full, targets, onCopy }: Props) {
  const [to, choose] = useState('')
  const target = targets?.find(item => item.id === to)
  function bind(partId: string) {
    const part = partById(partId)
    if (!part) return
    update({ base: part.base }, { partId })
  }
  return <div className="kit-zone">
    <div className="fs-row">
      <strong>{sources[note.source]} · {note.partId ? partById(note.partId)?.name ?? note.partId : '未绑定标准部位'}</strong>
      <label><input type="checkbox" checked={note.locked} onChange={e => update({}, { locked: e.target.checked })} />锁定热区</label>
    </div>
    {problem && <small className="fs-warning">{problem}</small>}
    <fieldset disabled={note.locked}>
      <div className="kit-fields">
        <label>标准部位<select value={note.partId ?? ''} onChange={e => bind(e.target.value)}>
          <option value="" disabled>选择部位</option>
          {note.partId && !partById(note.partId) && <option value={note.partId}>{note.partId}</option>}
          {standardParts.map(part => <option value={part.id} key={part.id}>{part.name} · {part.id}</option>)}
        </select></label>
        <label>部位编号<input maxLength={64} value={note.partId ?? ''} placeholder="可留空"
          onChange={e => update({}, { partId: e.target.value || undefined })} /></label>
        <label>热区编号<input maxLength={64} value={zone.id} onChange={e => update({ id: e.target.value },
          note.partId ? undefined : { partId: partById(e.target.value)?.id })} /></label>
        <label>形状<select value={zone.shape} onChange={e => update({ shape: e.target.value as Hotspot['shape'] })}>
          <option value="ellipse">椭圆</option><option value="rect">矩形</option></select></label>
        <label>基础分区<select value={zone.base} onChange={e => update({ base: e.target.value as Hotspot['base'] })}>
          <option value="head">头部</option><option value="body">身体</option></select></label>
        {(['x','y','width','height','priority'] as const).map((k,i) => <label key={k}>{['左','上','宽','高','优先级'][i]}
          <input type="number" step={i === 4 ? 1 : 'any'} min={0} max={i === 4 ? 255 : 1}
            value={zone[k]} onChange={e => update({ [k]: +e.target.value })} /></label>)}
      </div>
      {note.partId && !semanticId.test(note.partId) &&
        <small className="fs-warning">部位编号只可包含字母、数字、下划线或短横线。</small>}
      <small>左右按角色自身判断。部位编号可跨动作复用，热区编号须全包唯一。</small>
      <div className="fs-row">
        {(['touch','grip','prop'] as const).map(kind =>
          <label key={kind}><input type="checkbox" checked={zone.accepts.includes(kind)}
            onChange={e => update({ accepts: e.target.checked ? [...zone.accepts, kind] : zone.accepts.filter(k => k !== kind) })} />
            {uses[kind]}</label>)}
        <label><input type="checkbox" checked={zone.firstFrame !== undefined} onChange={e => update({
          firstFrame: e.target.checked ? frame : undefined, lastFrame: e.target.checked ? frame : undefined,
        })} />限制播放帧段</label>
      </div>
      {zone.firstFrame !== undefined && <div className="kit-fields">
        <label>热区首帧<input type="number" min={first} max={last} value={zone.firstFrame} onChange={e => update({ firstFrame: +e.target.value })} /></label>
        <label>热区末帧<input type="number" min={first} max={last} value={zone.lastFrame} onChange={e => update({ lastFrame: +e.target.value })} /></label>
      </div>}
      <div className="fs-row">
        <button type="button" disabled={!!problem} onClick={() => update({ x: 1 - (zone.x + zone.width) })}>水平镜像</button>
        <button type="button" onClick={remove}>移除此热区</button>
      </div>
    </fieldset>
    <div className="fs-row">
      <button type="button" disabled={full || !!problem} onClick={duplicate}>
        {first === last ? '复制为新热区' : '复制到当前帧'}</button>
      {!!targets?.length && onCopy && <>
        <label>复制到其他姿势<select value={target?.id ?? ''} onChange={e => choose(e.target.value)}>
          <option value="">选择姿势</option>
          {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
        <button type="button" disabled={full || !!problem || !target} onClick={() => {
          if (target) onCopy(zone, note, target.id)
        }}>复制到该姿势的首帧</button>
      </>}
    </div>
  </div>
}
