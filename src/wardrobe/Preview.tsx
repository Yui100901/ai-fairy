import { ClipAudition, clipLabel } from '../appearance/ClipAudition'
import { displayOrder, playbackClip, type ModelSource, type ModelInfo, type ModelSettings, type PlaybackSettings } from '../appearance/model3d'
import { actions as names, scenes, type Scene } from '../studio/model'
import { duetName, isDuet } from '../appearance/duetCatalog'
import type { Action } from '../appearance/actions'
import { useEffect, useMemo, useState } from 'react'
import { WardrobeFrame } from '../appearance/Fairy'
import { getFrame, type RenderFrame } from '../appearance/frame'
import { resolveAction, type Candidate, type Plan, type Region } from '../appearance/pack'

export type Persona = Partial<Record<'address' | 'relationship' | 'personality' | 'style' |
  'boundaries' | 'instructions' | 'examples', string>>

export interface Rule {
  enabled?: boolean
  action?: string
  lineIds?: string[]
  cooldown?: number
}
export interface Behavior {
  idleSeconds?: number
  events?: Partial<Record<Scene, Rule>>
}
export interface PublicModules {
  psychology?: import('../psychology/config').PsychologyModule
  persona?: Persona
  behavior?: Behavior
}
export interface Pack extends PublicModules, ModelSource {
  packId: string
  // Native installation handle for the editor, independent of profile edits.
  modelRevision?: string
  displayName: string
  attribution: string
  description?: string
  bytes: number
  actions: string[]
  interactionActions?: string[]
  counts: Record<string, number>
  warnings: string[]
  regions: Region[]
  hotspots?: Plan['hotspots']
  interactions?: import('../appearance/partBindings').Interactions
  layers?: Plan['layers']
  kinds: Candidate['kind'][]
  hasAudio: boolean
  hasPoster: boolean
  lineCount?: number
  lineAudioCount?: number
}

const label = (action: string) => isDuet(action) ? duetName(action) : names[action]
const formats = { still: '静图', strip: '精灵图', video: '透明视频' }
const regionName = { head: '头部', body: '身体' }

function describe(item: Candidate) {
  return formats[item.kind] + (item.hasAudio ? ' · 有音轨' : '')
}

function Sample({ packId, action, plan, index, outlines, previewClip, display }: {
  packId: string; action: string; plan?: Plan; index?: number; outlines: boolean
  previewClip?: number | null
  display?: ModelSettings
}) {
  const [listen, setListen] = useState(false)
  const [notice, setNotice] = useState('')
  const [overlay, setOverlay] = useState<Pick<RenderFrame, 'rect' | 'regions'>>()
  const [revision, retry] = useState(0)
  const asset = plan?.candidates[index ?? 0]
  const settings = useMemo<PlaybackSettings>(() => plan ? { packId, mode: '2d' }
    : { ...display, packId, mode: '3d', previewClip }, [packId, plan, previewClip, display])
  function align(canvas: HTMLCanvasElement) {
    const frame = getFrame(canvas)
    if (!frame?.regions.length) return setOverlay(undefined)
    const { rect, regions } = frame
    setOverlay(last => last?.regions === regions && last.rect.x === rect.x && last.rect.y === rect.y
      && last.rect.width === rect.width && last.rect.height === rect.height ? last : { rect, regions })
  }
  return <>
    <div className="wardrobe-thumb" role="img" aria-label={label(plan?.resolvedAction ?? action) + '预览'}>
      <WardrobeFrame action={action} packId={packId} size={100} plan={plan} candidate={index}
        revision={revision} modelSettings={settings} listen={listen} onNotice={setNotice}
        onPaint={align} onInvalidate={() => setOverlay(undefined)} />
      {outlines && overlay && <div className="wardrobe-outlines" aria-hidden="true" style={{
        left: 1 + overlay.rect.x * 100, top: 1 + overlay.rect.y * 100,
        width: overlay.rect.width * 100, height: overlay.rect.height * 100,
      }}>
        {overlay.regions.map(area => <span key={area.id} data-region={area.id} style={{
          left: area.x * 100 + '%', top: area.y * 100 + '%',
          width: area.width * 100 + '%', height: area.height * 100 + '%',
        }}>{regionName[area.id]}</span>)}
      </div>}
    </div>
    <div className="wardrobe-track">
      {asset?.hasAudio && <label className="wardrobe-audio">
        <input type="checkbox" checked={listen} onChange={event => setListen(event.target.checked)} />
        试听动作音轨（仅本次预览）
      </label>}
      {!plan && notice && !notice.startsWith('正在') &&
        <button type="button" onClick={() => retry(value => value + 1)}>重试三维预览</button>}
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

const personaLabels: Record<keyof Persona, string> = {
  address: '称呼', relationship: '关系', personality: '性格', style: '风格',
  boundaries: '边界', instructions: '指令', examples: '对话示例',
}

function TemplateDetails({ persona, behavior }: PublicModules) {
  return <>
    {persona ? <details>
      <summary>公开人设模板 · {Object.keys(persona).length} 项</summary>
      <p>换装不会改写私人人设。</p>
      {Object.entries(persona).map(([key, text]) =>
        <p key={key}><strong>{personaLabels[key as keyof Persona]}</strong>　{text}</p>)}
    </details> : <p>无公开人设模板。</p>}
    {behavior ? <details>
      <summary>行为预设 · {Object.keys(behavior.events ?? {}).map(k => scenes[k as Scene]).join('、')}
        {behavior.idleSeconds != null && (behavior.idleSeconds ? ' 空闲间隔 ' + behavior.idleSeconds + ' 秒' : ' 关闭空闲互动')}</summary>
      {Object.entries(behavior.events ?? {}).map(([scene, rule]) => <p key={scene}>
        <strong>{scenes[scene as Scene]}</strong>　{rule.enabled === false ? '关闭' : [
          rule.action ? names[rule.action] : '沿用台词或场景动作',
          rule.lineIds?.join('、') ?? '按场景选句',
          '冷却 ' + (rule.cooldown ?? 0) + ' 秒',
        ].join(' · ')}
      </p>)}
      <p>未设置的项目沿用默认行为，本机覆盖优先。</p>
    </details> : <p>使用默认行为，台词按场景选取。</p>}
  </>
}

function ModelDetails({ model, listClips }: { model: ModelInfo; listClips: boolean }) {
  return <>
    <p>{model.type === 'vrm' ? 'VRM 1.0' : 'GLB'} · {model.title || '未命名模型'}
      {model.version && ' · 版本 ' + model.version}</p>
    <p>模型作者 · {model.authors?.join('、') || '未注明'}</p>
    <details>
      <summary>使用条件与分享范围</summary>
      <p>{model.license || '未提供使用条件，请向模型作者确认。'}</p>
      <p>含模型的形象包仅在本机使用，不自动导出。请遵守作者的使用条件。</p>
    </details>
    {listClips && (model.animations.length ? <details>
      <summary>{model.animations.length} 个动画片段</summary>
      {model.animations.map((_, index) => <p key={index}>{clipLabel(model, index)}</p>)}
    </details> : <p>无内嵌动画，可直接显示模型。</p>)}
    {listClips && !!model.expressions.length && <p>表情 · {model.expressions.join('、')}</p>}
  </>
}

interface PreviewProps { pack: Pack; size: string; display?: ModelSettings }

export function Preview({ pack, size, display }: PreviewProps) {
  const settings = display?.packId === pack.packId ? display : undefined
  return <PackPreview key={[pack.packId, pack.model?.assetId, settings?.mode].join('/')}
    pack={pack} size={size} display={settings} />
}

function PackPreview({ pack, size, display }: PreviewProps) {
  const [action, setAction] = useState('idle')
  const [previewClip, setPreviewClip] = useState<number | null>()
  const [outlines, setOutlines] = useState(false)
  const [mode, setMode] = useState(() => displayOrder({
    ...pack, candidates: pack.kinds, posterAvailable: pack.hasPoster,
  }, pack.packId, display)[0])
  const model = mode === '3d' ? pack.model : undefined
  const clip = model && playbackClip(model, action as Action, { clips: display?.clips, previewClip }).index
  const duetSlots = pack.actions.filter(isDuet)
  const poses = ['idle', 'touched', 'low']
  function standard(id: string) {
    setPreviewClip(undefined)
    setAction(id)
  }
  return <>
    <div className="wardrobe-meta">
      <strong>{pack.displayName} · {size}</strong>
      {pack.kinds.length > 0 && <p>{pack.actions.length - duetSlots.length} / {Object.keys(names).length} 个动作
        {!!duetSlots.length && ' · 双宠动作 ' + duetSlots.length + ' 项'} · {pack.kinds.map(kind => formats[kind]).join('、')}
        {pack.hasPoster && ' · 有封面'}{pack.hasAudio && ' · 预览默认静音'}</p>}
      {pack.model && <ModelDetails model={pack.model} listClips={!model} />}
      {pack.model && pack.kinds.length > 0 && <div className="wardrobe-poses" role="group" aria-label="仅切换当前预览">
        <button type="button" aria-pressed={mode === '2d'} onClick={() => { setPreviewClip(undefined); setMode('2d') }}>预览 2D</button>
        <button type="button" aria-pressed={mode === '3d'} onClick={() => { if (isDuet(action)) standard('idle'); setMode('3d') }}>预览 3D</button>
      </div>}
      {pack.description && <p>{pack.description}</p>}
      {pack.lineCount ? <p>{pack.lineCount} 句原配台词 · {pack.lineAudioCount ?? 0} 段语音</p>
        : <p>未附台词库，保留内置互动。</p>}
      {pack.psychology && <details>
        <summary>心理配方 · {pack.psychology.id} · 修订 {pack.psychology.revision}</summary>
        <p>此附件仅供预览。换装不会替换本只性格，也不会启用互动。</p>
        {pack.psychology.dependencies?.map(d => <p key={d.sourceId}>
          {d.sourceId} v{d.major} · {d.actions.join('、')}
        </p>)}
      </details>}
      <TemplateDetails persona={pack.persona} behavior={pack.behavior} />
      <div className="wardrobe-poses" role="group" aria-label="预览姿态">
        {poses.map(id => (
          <button type="button" key={id} aria-pressed={previewClip === undefined && action === id}
            onClick={() => standard(id)}>{names[id]}</button>
        ))}
      </div>
      <label className="wardrobe-list">预览动作
        <select aria-label="预览动作" value={action} onChange={event => standard(event.target.value)}>
          {Object.entries(names).map(([id, name]) =>
            <option key={id} value={id}>{name}{!model && ' · ' + (pack.counts[id] ? pack.counts[id] + ' 项' : '自动回退')}</option>)}
          {!model && !!duetSlots.length && <optgroup label="双宠动作">
            {duetSlots.map(id => <option key={id} value={id}>{duetName(id)} · {pack.counts[id]} 项</option>)}
          </optgroup>}
        </select>
      </label>
    </div>
    {model ? <div className="wardrobe-preview" role="group" aria-label={pack.displayName + '预览'}>
      <div className="wardrobe-selection">
        <strong>{model.type.toUpperCase()} · {clip == null ? '基础姿态' : '#' + clip + ' ' + (model.animations[clip]?.name.trim() || '未命名')}</strong>
      </div>
      <Sample packId={pack.packId} action={action} outlines={outlines} display={display} previewClip={previewClip} />
    </div> : <ActionPreview key={action} pack={pack} action={action} outlines={outlines} />}
    {model && <ClipAudition model={model} value={previewClip} onChange={setPreviewClip} />}
    {pack.regions.length > 0 && <label className="wardrobe-audio">
      <input type="checkbox" checked={outlines} onChange={event => setOutlines(event.target.checked)} />
      显示热区 · {pack.regions.map(area => regionName[area.id]).join('、')}
    </label>}
    {pack.attribution && <p>{pack.attribution}</p>}
    {pack.warnings.map((text, i) => <p key={i} className="warning">{text}</p>)}
  </>
}
