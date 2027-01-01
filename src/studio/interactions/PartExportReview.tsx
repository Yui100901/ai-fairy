import { useEffect, useState } from 'react'
import type { Interactions, PartRule } from '../../appearance/partBindings'
import type { Hotspot } from '../../appearance/hotspots'
import { lineStages, scenes, type LineStage, type Scene, type StudioApi } from '../model'
import { emotions, gestures, partCatalog, stages } from './partRuleOptions'

export interface PartExportInput {
  petId: string
  revision: number
  workId: string
  studioRevision: number
}

export interface PartApproval {
  input: PartExportInput
  fingerprint: string
  confirmed: boolean
}

interface Reference {
  before: string | null
  text: string | null
  changed: boolean
  problem?: string | null
  scene?: Scene | null
  stage?: LineStage | null
  hotspot?: string | null
}

export interface PartReview {
  fingerprint: string
  interactions: Interactions
  hotspots: Hotspot[]
  references: Record<string, Reference>
  original?: string | null
  originalId?: string | null
  target?: string | null
  targetId?: string | null
  changed: boolean
}

// Deploy remounts on every selection/revision change. Discard late replies
// even when the same pet is selected again after opting out.
export function usePartReview(api: StudioApi | undefined, input: PartExportInput | undefined, target?: string) {
  const [review, setReview] = useState<PartReview>()
  const [error, report] = useState('')
  const [confirmed, confirm] = useState(false)
  const [enabled, enable] = useState(false)
  const key = JSON.stringify(input)
  useEffect(() => {
    if (!enabled || !input) return
    let active = true
    async function load(source: PartExportInput) {
      try {
        const value = await api?.reviewParts?.(source)
        if (!value || (value.targetId ?? undefined) !== target) throw Error()
        if (active) setReview(value)
      } catch {
        if (active) report('无法核对当前精灵和作品的部位设置，请取消合并并重新选择来源。')
      }
    }
    void load(input)
    return () => { active = false }
  }, [api, enabled, key, target])

  function toggle(checked: boolean) {
    enable(checked)
    setReview(undefined)
    confirm(false)
    report('')
  }

  const approval = enabled && review && input && (!review.changed || confirmed)
    ? { input, fingerprint: review.fingerprint, confirmed } : undefined
  return { enabled, toggle, approval, review, error, confirmed, confirm }
}

function RuleDetails({ rule, refLine }: { rule: PartRule; refLine?: Reference }) {
  const conditions = [
    rule.stage && stages[rule.stage], rule.whenEmotion && '当前情绪为' + emotions[rule.whenEmotion],
    rule.priority != null && '优先级 ' + rule.priority, rule.weight != null && '权重 ' + rule.weight,
    rule.cooldownMs != null && '冷却 ' + rule.cooldownMs + ' 毫秒',
  ].filter(Boolean)
  return <li>
    {rule.id} · {conditions.length ? conditions.join(' · ') : '无附加条件'}
    {rule.disabled && <strong> · 显式禁用</strong>}
    {rule.action && <span> · 动作 {rule.action}</span>}
    {rule.emotion && <span> · 情绪 {emotions[rule.emotion]}</span>}
    {rule.line && <span> · 自写短句「{rule.line}」</span>}
    {rule.lineId && <div style={{ whiteSpace: 'pre-wrap' }}>台词编号 {rule.lineId} · {refLine?.text == null ? '随包库未找到' :
      <>随包正文「{refLine.text}」{refLine.scene && ' · ' + scenes[refLine.scene]}
        {refLine.stage && ' · ' + lineStages[refLine.stage][1]}{refLine.hotspot && ' · 热区 ' + refLine.hotspot}</>}
      {refLine?.problem && <p className="fs-warning">引用失效 · {refLine.problem}</p>}
    </div>}
  </li>
}

export function PartExportReview({ state, owner }: { state: ReturnType<typeof usePartReview>; owner: string }) {
  const { review, confirmed, confirm } = state
  if (!review) return <p role="status">{state.error || '正在核对随包内容…'}</p>
  const { interactions, hotspots, references, original, originalId, target, targetId } = review
  const catalog = partCatalog({}, interactions)
  const name = (id: string) => catalog.get(id)?.name ?? id
  const rules = interactions.rules ?? []
  const groups = new Map<string, PartRule[]>()
  for (const rule of rules) {
    const group = rule.partId + '/' + rule.gesture
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(rule)
  }
  const refs = rules.filter(r => r.lineId)
  const missing = refs.filter(r => references[r.id]?.text == null)
  const newlyBound = refs.filter(r => references[r.id]?.before == null && references[r.id]?.text != null)
  const invalid = refs.filter(r => references[r.id]?.problem)
  const changes = refs.filter(r => references[r.id]?.changed)
  return <div className="fs-confirm">
    <p>来源 · {owner} 的已保存设计，作品快照不参与合并。下列内容包括保留的作者设置。</p>
    <p>本只有效库 · {original ? original + ' · ' + originalId : '无台词库'}<br />
      实际随包库 · {target ? target + ' · ' + targetId : '无台词库'}</p>
    <p>只携带作品选定的台词和原音，不会额外附带本只台词库、原音或授权。标注来源、锁定状态及好感度留在本机。</p>
    <details open><summary>部位名称与绑定 · {hotspots.length} 个热区</summary>
      <ul>
        {interactions.parts?.map(p => <li key={p.id}>{p.name} · {p.id} · 父级 {name(p.parent ?? p.base)}
          {p.opposite && ' · 对侧 ' + name(p.opposite)}</li>)}
        {hotspots.map(h => {
          const part = interactions.zones?.[h.id] ?? h.base
          return <li key={'zone/' + h.id}>{h.id} → {name(part)} · {part} · {h.action}
            {h.firstFrame != null && ' · 帧 ' + h.firstFrame + '–' + h.lastFrame}</li>
        })}
      </ul>
    </details>
    {[...groups].map(([key, rows]) => <details key={key}>
      <summary>{name(rows[0]!.partId)} · {gestures[rows[0]!.gesture]} · {rows.length} 条规则</summary>
      <ul>{rows.map(r => <RuleDetails key={r.id} rule={r} refLine={references[r.id]} />)}</ul>
    </details>)}
    {!!missing.length && <p className="fs-warning">有 {missing.length} 条规则引用了作品台词库中没有的台词，保留编号 · {missing.map(r => r.lineId).join('、')}</p>}
    {!!newlyBound.length && <p className="fs-warning">本只库未找到以下编号，随包后可能首次触发 · {newlyBound.map(r => r.lineId).join('、')}</p>}
    {!!invalid.length && <p className="fs-warning">存在失效引用，请展开核对 · {invalid.map(r => r.lineId).join('、')}</p>}
    {review.changed && <>
      <strong>同编号跨库换词</strong>
      <ul style={{ whiteSpace: 'pre-wrap' }}>{changes.map(r => <li key={r.id}>{r.lineId} · 本只「{references[r.id]!.before}」 → 随包「{references[r.id]!.text}」</li>)}</ul>
      <label className="fs-check"><input type="checkbox" checked={confirmed} onChange={e => confirm(e.target.checked)} />
        我已核对并同意使用随包库的替换正文</label>
    </>}
    <button type="button" onClick={() => state.toggle(false)}>取消合并</button>
  </div>
}
