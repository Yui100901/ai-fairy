import { useEffect, useRef, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { PackFrame } from '../appearance/PackFairy'
import { resolveAction, type Candidate, type Plan, type Region } from '../appearance/pack'

export interface Pack {
  packId: string
  displayName: string
  attribution: string
  bytes: number
  actions: string[]
  counts: Record<string, number>
  warnings: string[]
  regions: Region[]
  kinds: Candidate['kind'][]
  hasAudio: boolean
  hasPoster: boolean
}

const names: Record<string, string> = {
  idle: '待机', happy: '开心', tired: '疲惫', sleep: '打盹', listening: '聆听',
  thinking: '思考', talking: '说话', touched: '摸头', moving: '移动', dragging: '拖动',
  playing: '玩耍', low: '低额', empty: '额度用尽', done: '完成', restored: '额度恢复',
}
const formats = { still: '静图', strip: '精灵图', video: '透明视频' }
const regionName = { head: '头部', body: '身体' }

function describe(item: Candidate) {
  return formats[item.kind] + (item.hasAudio ? ' · 有音轨' : '')
}

function Sample({ packId, action, plan, index, outlines }: {
  packId: string; action: string; plan: Plan; index: number; outlines: boolean
}) {
  const [listen, setListen] = useState(false)
  const [notice, setNotice] = useState('')
  const [aspect, setAspect] = useState(0)
  const container = useRef<HTMLDivElement>(null)
  const asset = plan.candidates[index]!
  useEffect(() => {
    const el = container.current!
    const align = () => setAspect(Number(el.querySelector('canvas')?.dataset.aspect) || 0)
    align()
    el.addEventListener('fairy-frame-ready', align)
    return () => el.removeEventListener('fairy-frame-ready', align)
  }, [])
  return <>
    <div className="wardrobe-thumb" ref={container} role="img" aria-label={names[plan.resolvedAction] + '预览'}>
      <PackFrame action={action} packId={packId} size={100} plan={plan} candidate={index}
        listen={listen} onNotice={setNotice}
        fallback={<Fairy petId="codex" pose="idle" size={100} />} />
      {outlines && aspect > 0 && <div className="wardrobe-outlines" aria-hidden="true" style={{
        width: Math.min(1, aspect) * 100, height: Math.min(1, 1 / aspect) * 100,
      }}>
        {plan.regions.map(area => <span key={area.id} data-region={area.id} style={{
          left: area.x * 100 + '%', top: area.y * 100 + '%',
          width: area.width * 100 + '%', height: area.height * 100 + '%',
        }}>{regionName[area.id]}</span>)}
      </div>}
    </div>
    <div className="wardrobe-track">
      {asset.hasAudio && <label className="wardrobe-audio">
        <input type="checkbox" checked={listen} onChange={event => setListen(event.target.checked)} />
        试听动作音轨（仅本次预览）
      </label>}
      {notice && <p role="status" className="wardrobe-note">{notice}</p>}
    </div>
  </>
}

function ActionPreview({ pack, action, outlines }: {
  pack: Pack; action: string; outlines: boolean
}) {
  const [plan, setPlan] = useState<Plan | null>()
  const [index, setIndex] = useState(0)
  useEffect(() => {
    let active = true
    void resolveAction(pack.packId, action).then(result => {
      if (active) setPlan(result?.candidates?.length ? result : null)
    }).catch(() => { if (active) setPlan(null) })
    return () => { active = false }
  }, [pack.packId, action])

  if (!plan) return <p role="status">{plan === null ? '动作预览不可用。' : '正在读取动作…'}</p>
  const asset = plan.candidates[index]!
  return <div className="wardrobe-preview" role="group" aria-label={pack.displayName + '预览'}>
    <div className="wardrobe-selection">
      {plan.resolvedAction !== action && <p>没有专属动作，使用“{names[plan.resolvedAction]}”。</p>}
      {plan.candidates.length === 1 ? <strong>{describe(asset)}</strong> :
        <label>候选素材 · {index + 1} / {plan.candidates.length}
          <select aria-label="候选素材" value={index} onChange={event => setIndex(Number(event.target.value))}>
            {plan.candidates.map((item, i) => <option key={item.assetId} value={i}>
              {i + 1} · {formats[item.kind]}
            </option>)}
          </select>
        </label>}
      {asset.kind === 'strip' && <p>{asset.frameCount} 帧 · {asset.fps} FPS</p>}
      {asset.kind === 'video' && <p>无法播放时使用{asset.hasPoster ? '专属静态图' : plan.posterAvailable
        ? '随包静态图' : plan.idleStillId != null ? '待机首帧' : '内置形象'}。</p>}
    </div>
    <Sample key={asset.assetId} packId={pack.packId} action={action} plan={plan} index={index} outlines={outlines} />
  </div>
}

export function Preview({ pack, size }: { pack: Pack; size: string }) {
  const [action, setAction] = useState('idle')
  const [outlines, setOutlines] = useState(false)
  const poses = ['idle', 'touched', 'low']
  return <>
    <div className="wardrobe-meta">
      <strong>{pack.displayName} · {size}</strong>
      <p>{pack.actions.length} / {Object.keys(names).length} 个动作 · {pack.kinds.map(kind => formats[kind]).join('、')}
        {pack.hasPoster && ' · 有封面'}{pack.hasAudio && ' · 预览默认静音'}</p>
      <div className="wardrobe-poses" role="group" aria-label="预览姿态">
        {poses.map(id => (
          <button type="button" key={id} aria-pressed={action === id}
            onClick={() => setAction(id)}>{names[id]}</button>
        ))}
      </div>
      <label className="wardrobe-list">预览动作
        <select aria-label="预览动作" value={action} onChange={event => setAction(event.target.value)}>
          {Object.entries(names).map(([id, name]) =>
            <option key={id} value={id}>{name} · {pack.counts[id] ? pack.counts[id] + ' 项' : '自动回退'}</option>)}
        </select>
      </label>
    </div>
    <ActionPreview key={action} pack={pack} action={action} outlines={outlines} />
    {pack.regions.length > 0 && <label className="wardrobe-audio">
      <input type="checkbox" checked={outlines} onChange={event => setOutlines(event.target.checked)} />
      显示热区 · {pack.regions.map(area => regionName[area.id]).join('、')}
    </label>}
    <p>{pack.attribution || '未提供作者或授权说明'}</p>
    {pack.warnings.map((text, i) => <p key={i} className="warning">{text}</p>)}
  </>
}
