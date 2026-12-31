import { useEffect, useState } from 'react'
import type { AtomicAction } from '../../appearance/actionProtocol'
import type { BindingCandidate, BindingLayer } from '../../appearance/catalog'
import { actionNames } from '../../appearance/actions'
import type { AuthorApi, MediaList } from './api'
import { NumberField } from './Fields'
import { nextKey } from './builder'
import { clipOptions } from '../modelMappings'

type Contact = NonNullable<BindingCandidate['markers']>[number]

const empty: MediaList = { assets: [], nodes: [], bones: [] }
const poses: Record<string, string> = actionNames
const mediaNames = { still: '静图', strip: '精灵图', video: '视频' }

function sources(media: MediaList): [string, string][] {
  const choices: [string, string][] = media.assets.map(item => [
    'asset/' + item.key, mediaNames[item.kind] + ' · ' + item.key +
      (item.aliases.length ? ' · ' + item.aliases.map(key => poses[key] ?? key).join('、') : ''),
  ])
  if (media.model) for (const clip of clipOptions(media.model)) choices.push(['clip/' + clip.index, clip.label])
  return choices
}
export function candidate(key: string, media: MediaList, atom: AtomicAction): BindingCandidate {
  const row: BindingCandidate = { weight: 1, mode: 'once' }
  let duration = 0
  if (key.startsWith('clip/')) {
    row.clip = Number(key.slice(5))
    row.inMs = 0
    row.outMs = duration = media.model ? clipOptions(media.model)[row.clip]?.durationMs ?? 0 : 0
  } else {
    row.asset = key.slice(6)
    const item = media.assets.find(a => a.key === row.asset)
    if (item?.kind === 'strip') {
      row.firstFrame = 0
      row.lastFrame = item.frameCount - 1
      duration = Math.ceil(item.frameCount * 1000 / item.fps)
    }
  }
  if (duration > 0) row.markers = atom.markers.map(m => ({
    id: m.id, atMs: Math.max(0, Math.min(duration - 1, Math.round(m.atMs * duration / Math.max(1, atom.durationMs)))),
    ...(row.asset ? { x: .5, y: .5 } : {}),
  }))
  return row
}

function ContactEditor({ contact, media, number, model, update, remove }: {
  contact: Contact; media: MediaList; number: number; model: boolean
  update: (value: Contact) => void; remove: () => void
}) {
  const field = '素材标记 ' + number
  return <div className="as-contact">
    <div className="as-fields">
      <label>标记编号<input aria-label={field + ' 编号'} value={contact.id}
        onChange={event => update({ ...contact, id: event.target.value })} /></label>
      <NumberField label={field + '（毫秒）'} max={600000} value={contact.atMs}
        change={atMs => update({ ...contact, atMs })} />
      <button type="button" onClick={remove}>删除接点</button>
    </div>
    {model ? <label>接点位置<select aria-label={field + ' 接点位置'}
      value={contact.bone ? 'bone/' + contact.bone : contact.node ? 'node/' + contact.node : ''}
      onChange={event => {
        const key = event.target.value
        update({ id: contact.id, atMs: contact.atMs, ...(key && { [key.slice(0, 4)]: key.slice(5) }) })
      }}>
      <option value="">仅时间标记</option>
      {media.bones.map(bone => <option value={'bone/' + bone} key={bone}>人形骨骼 · {bone}</option>)}
      {media.nodes.map(node => <option value={'node/' + node} key={node}>节点 · {node}</option>)}
    </select></label> : <div className="as-fields">
      <NumberField label={field + ' 横坐标'} step={.01} max={1} value={contact.x ?? .5}
        change={x => update({ ...contact, x, y: contact.y ?? .5 })} />
      <NumberField label={field + ' 纵坐标'} step={.01} max={1} value={contact.y ?? .5}
        change={y => update({ ...contact, x: contact.x ?? .5, y })} />
      <div className="as-point" aria-label="相对可见区域的接点" role="img">
        <span style={{ left: (contact.x ?? .5) * 100 + '%', top: (contact.y ?? .5) * 100 + '%' }} />
      </div>
    </div>}
  </div>
}

function CandidateEditor({ row, index, media, atom, update, remove }: {
  row: BindingCandidate; index: number; media: MediaList; atom: AtomicAction
  update: (row: BindingCandidate) => void; remove?: () => void
}) {
  const options = sources(media)
  const selected = row.clip != null ? 'clip/' + row.clip : 'asset/' + row.asset
  const asset = media.assets.find(item => item.key === row.asset)
  const clip = row.clip == null ? undefined : media.model?.animations[row.clip]
  const max = clip ? Math.round(clip.duration * 1000) : 600000
  const markers = row.markers ?? []
  return <div className="as-candidate">
    <div className="fs-row"><strong className="fs-grow">候选 {index + 1}</strong>
      {remove && <button type="button" onClick={remove}>移除候选</button>}</div>
    <label>使用素材<select aria-label={'候选素材 ' + (index + 1)} value={selected}
      onChange={event => update(candidate(event.target.value, media, atom))}>
      {!options.some(([key]) => key === selected) && <option value={selected}>素材失效 · {selected}</option>}
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {asset?.kind === 'strip' && <>
      <p>{asset.frameCount} 帧 · {asset.fps} 帧/秒。首帧从 0 起，包含末帧。</p>
      <div className="fs-fields">
        <NumberField label="首帧" value={row.firstFrame ?? 0} max={asset.frameCount - 1}
          change={firstFrame => update({ ...row, firstFrame })} />
        <NumberField label="末帧" value={row.lastFrame ?? asset.frameCount - 1} max={asset.frameCount - 1}
          change={lastFrame => update({ ...row, lastFrame })} />
      </div>
    </>}
    {(clip || asset?.kind === 'video') && <>
      <div className="fs-fields">
        <NumberField label="入点（毫秒）" max={max - 1} value={row.inMs ?? 0} change={inMs => update({ ...row, inMs })} />
        <label>出点（毫秒，不含）<input type="number" min={1} max={max} placeholder="直到片尾"
          value={row.outMs ?? ''} onChange={event => update({ ...row, outMs: event.target.value ? event.target.valueAsNumber : undefined })} /></label>
      </div>
      {!clip && <p>视频仅支持时间裁剪，不提供精确交接标记。</p>}
    </>}
    <div className="fs-fields">
      <NumberField label="候选权重" min={1} max={1000} value={row.weight ?? 1} change={weight => update({ ...row, weight })} />
      <label>播放方式<select value={row.mode ?? 'once'} onChange={event => update({
        ...row, mode: event.target.value as BindingCandidate['mode'],
      })}><option value="once">单次</option><option value="loop">循环</option><option value="hold">保持末帧</option></select></label>
    </div>
    {(clip || asset?.kind === 'strip') && <>
      <p>标记使用原素材的绝对毫秒。{clip ? '选择模型节点或人形骨骼定位。' : '用 0–1 的相对坐标定位接点。'}</p>
      {markers.map((m, i) => <ContactEditor key={i} media={media} model={!!clip} contact={m} number={i + 1}
        update={value => update({ ...row, markers: markers.map((other, j) => j === i ? value : other) })}
        remove={() => update({ ...row, markers: markers.filter((_, j) => j !== i) })} />)}
      <button type="button" disabled={markers.length >= 64} onClick={() => {
        const missing = atom.markers.find(m => !markers.some(current => current.id === m.id))
        const start = asset ? Math.ceil((row.firstFrame ?? 0) * 1000 / asset.fps) : row.inMs ?? 0
        const marker = { id: missing?.id ?? nextKey(markers, 'release'),
          atMs: Math.max(start, missing?.atMs ?? start, (markers.at(-1)?.atMs ?? -1) + 1) }
        update({ ...row, markers: [...markers, clip ? marker : { ...marker, x: .5, y: .5 }] })
      }}>添加素材接点</button>
    </>}
  </div>
}

export function BindingEditor({ api, atom, packId, layer, inherited, change }: {
  api: Pick<AuthorApi, 'media'>; atom: AtomicAction; packId: string; layer: BindingLayer
  inherited: string; change: (layer: BindingLayer) => void
}) {
  const [loaded, setLoaded] = useState<{ id: string; media: MediaList; error?: string }>()
  const media = loaded?.id === packId ? loaded.media : empty
  useEffect(() => {
    let active = true
    if (packId) api.media(packId).then(media => {
      if (active) setLoaded({ id: packId, media })
    }, () => {
      if (active) setLoaded({ id: packId, media: empty, error: '形象已不可用，可恢复继承并重新选择。' })
    })
    return () => { active = false }
  }, [api, packId])
  if (!packId) return <p>请先选择已安装的角色包。内置形象可试演基础动作及显式替代。</p>
  const first = sources(media)[0]?.[0]
  const mode = layer === null ? 'inherit' : layer === 'skip' ? 'skip' : 'replace'
  return <div className="as-bindings">
    {loaded?.id === packId ? loaded.error && <p role="alert">{loaded.error}</p> : <p>正在读取素材目录…</p>}
    <label>映射方式<select aria-label="映射方式" value={mode} onChange={event => {
      const value = event.target.value
      if (value === 'replace') { if (first) change([candidate(first, media, atom)]) }
      else change(value === 'skip' ? 'skip' : null)
    }}>
      <option value="inherit">继承 · {inherited}</option>
      <option value="replace" disabled={!first}>覆盖 · 自选素材</option>
      <option value="skip">跳过直接映射</option>
    </select></label>
    {mode === 'skip' && <p>跳过该动作在下层的直接映射，依序检查{atom.fallback || '待机'}。</p>}
    {Array.isArray(layer) && <>
      {layer.map((row, index) => <CandidateEditor key={index} row={row} media={media} index={index} atom={atom}
        update={next => change(layer.map((other, i) => i === index ? next : other))}
        remove={layer.length > 1 ? () => change(layer.filter((_, i) => i !== index)) : undefined} />)}
      <button type="button" disabled={!first || layer.length >= 16}
        onClick={() => { if (first) change([...layer, candidate(first, media, atom)]) }}>添加候选素材</button>
    </>}
  </div>
}
