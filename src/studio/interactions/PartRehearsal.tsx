import { useEffect, useRef, useState } from 'react'
import { actionPose } from '../../appearance/actions'
import { Fairy } from '../../appearance/Fairy'
import { getFrame } from '../../appearance/frame'
import type { Part, PartDesign, PartEmotion, PartGesture } from '../../appearance/partBindings'
import type { Profile } from '../../profiles/model'
import { emotions, gestures } from './partRuleOptions'
import { previewPartReply, type PartTrial } from './partTrial'
import { sources, type ZoneNote } from './zoneDraft'

interface Hit {
  id: string
  partId: string
  note?: ZoneNote
  geometry: string
}

interface Props {
  pet: Profile
  design: PartDesign | null
  parts: Map<string, Part>
  hit?: Hit
  disabled: boolean
  dimension: '2d' | '3d'
}

const labels = { owner: '本只设置', author: '作者设置', fallback: '通用反馈' }

function Sample({ pet, action, dimension }: Pick<Props, 'pet' | 'dimension'> & { action: string }) {
  const [notice, report] = useState('')
  const [paint, setPaint] = useState('')
  const packId = pet.packId!
  return <div className="part-sample">
    <Fairy target="home" purpose="preview" instanceId={pet.id} revision={pet.generation}
      modelSettings={{ ...pet.modelSettings, packId, mode: dimension }} packId={packId}
      appearance={pet.appearance} size={96} pose={actionPose(action.replace(/^core:/, ''))}
      action={action} onNotice={report} onModelFailure={report}
      onInvalidate={() => setPaint('')} onPaint={canvas => {
        const frame = getFrame(canvas)
        if (!frame || frame.placeholder) return
        const actual = frame.interaction
        setPaint(actual ? [actual.selected, actual.media, actual.reason].filter(Boolean).join(' · ') : '已绘制')
      }} />
    <span>请求动作 · <bdi>{action}</bdi>
      {paint && <small>画面 · {paint}</small>}
      {notice && <small>{notice}</small>}
    </span>
  </div>
}

function Result({ trial, pet, parts, dimension }: Pick<Props, 'pet' | 'parts' | 'dimension'> & { trial: PartTrial }) {
  const via = trial.matchedPart
  return <div className="part-result" aria-live="polite">
    <strong>{labels[trial.source]}{trial.ruleId && ' · ' + trial.ruleId}</strong>
    {via && via !== trial.partId && <span>沿用 {parts.get(via)?.name ?? via} 的规则</span>}
    {trial.reason && <span>{trial.reason}</span>}
    {trial.action && <Sample pet={pet} action={trial.action} dimension={dimension} />}
    {trial.line && <q><bdi>{trial.line}</bdi></q>}
    {trial.emotion && <span>情绪 · {emotions[trial.emotion as PartEmotion] ?? trial.emotion}</span>}
  </div>
}

export function PartRehearsal({ pet, design, hit, parts, dimension, disabled }: Props) {
  const [gesture, choose] = useState<PartGesture>('tap')
  const [result, set] = useState<PartTrial | string>()
  const [busy, wait] = useState(false)
  const token = useRef(0)
  // A trial is explicitly requested. No native service is polled while idle.
  useEffect(() => {
    token.current++
    set(undefined)
    wait(false)
    return () => { token.current++ }
  }, [design, hit?.id, gesture, disabled, dimension, pet.id, pet.packId, pet.revision])
  async function show() {
    if (!hit || disabled || busy) return
    const id = ++token.current
    set(undefined)
    wait(true)
    try {
      const trial = await previewPartReply(pet, design, hit.id, gesture)
      if (token.current === id) set(trial)
    } catch (error) {
      if (token.current === id) set(typeof error === 'string' ? error : '无法试触，请检查草稿和当前形象。')
    } finally {
      if (token.current === id) wait(false)
    }
  }
  return <section className="part-trial" aria-label="试触反馈">
    <div className="part-tools">
      <strong>试触</strong>
      <label>模拟手势<select value={gesture} onChange={e => choose(e.target.value as PartGesture)}>
        {Object.entries(gestures).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <button type="button" disabled={busy || disabled || !hit} onClick={() => void show()}>
        {busy ? '正在试触…' : '静音试演'}</button>
    </div>
    {hit ? <p>命中 <bdi>{parts.get(hit.partId)?.name ?? hit.partId}</bdi> · <bdi>{hit.id}</bdi>
      {' · ' + hit.geometry + ' · ' + sources[hit.note?.source ?? 'author']}{hit.note?.locked && ' · 已锁定'}</p>
      : <p>在已标定的位置轻点，查看命中的部位。空白和透明区域不触发。</p>}
    <small>只读当前情绪。试演不消耗冷却，不修改记忆或情绪，不发往桌面。实际回应还会受现场任务和冷却影响。</small>
    {typeof result === 'string' ? <p role="alert">{result}</p> : result &&
      <Result trial={result} parts={parts} pet={pet} dimension={dimension} />}
  </section>
}
