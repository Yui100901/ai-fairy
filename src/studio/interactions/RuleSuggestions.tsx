import { useState } from 'react'
import type { Interactions, PartGesture, PartRule } from '../../appearance/partBindings'
import { describe } from '../vision/frames'
import type { RuleSuggestion } from './installedVision'
import { PartRuleForm } from './PartRuleForm'
import { emotions, gestures, group, ruleError, ruleSummary, tableError, uniqueRuleId, type Feedback } from './partRuleOptions'
import { partById } from './parts'

export interface Suggestions {
  items: RuleSuggestion[]
  resolve: (item: RuleSuggestion, table?: Interactions) => void
}

// The source pose describes the mark. Only explicitly suggested feedback
// belongs in a rule; no provider-supplied IDs, conditions or priorities.
function suggested({ partId, suggestion }: RuleSuggestion, id: string): PartRule {
  const { action, emotion, line } = suggestion
  return { id, partId, gesture: 'tap', ...(action && { action: 'core:' + action }),
    ...(emotion && { emotion }), ...(line && { line }) }
}

interface Common {
  options: Feedback
  disabled?: boolean
}

export function RuleSuggestions({ items, resolve, review, options, disabled }: Suggestions & Common & {
  review: (item: RuleSuggestion) => void
}) {
  return <section className="pr-stack" aria-label="待选反馈建议">
    <strong>待选反馈建议 · {items.length}</strong>
    <p>建议只在本次编辑中保留。逐项复核后可加入草稿，放弃建议仍保留热区。</p>
    {items.map(item => <div className="pr-source pr-stack" key={item.zoneId}>
      <strong>{partById(item.partId)?.name} · {describe(item)}{item.uncertain && ' · 不确定'}</strong>
      <p>{ruleSummary(suggested(item, ''), options)}</p>
      <div className="pr-row">
        <button type="button" disabled={disabled} onClick={() => review(item)}>复核建议</button>
        <button type="button" disabled={disabled} onClick={() => resolve(item)}>放弃建议</button>
      </div>
    </div>)}
  </section>
}

const touches = ['tap', 'double', 'hold', 'stroke', 'tickle', 'repeat'] as const

export function ReviewSuggestion({ item, value, author, options, disabled, cancel, append }: Common & {
  item: RuleSuggestion
  value: Interactions
  author: Interactions
  cancel: () => void
  append: (table: Interactions) => void
}) {
  const [row, update] = useState(() => suggested(item, uniqueRuleId(author, value, [])))
  const local = group(value, item.partId, row.gesture)
  const inherited = local.length ? [] : group(author, item.partId, row.gesture)
  const previous = local.length ? local : inherited
  // A local group shadows its author group. Carry forward every effective
  // entry without changing existing IDs, weights, conditions or order.
  const next = { ...value, rules: [...value.rules ?? [], ...inherited, row] }
  const error = previous.some(r => r.disabled && !r.stage && !r.whenEmotion)
    ? '本组已禁用，请选择其他手势。'
    : row.disabled ? '如需禁用反馈，请取消复核后编辑本组。'
    : row.emotion && !Object.hasOwn(emotions, row.emotion) ? '请选择有效情绪。'
    : ruleError(row, options) || tableError(author, next)
  return <section className="part-rules pr-stack" aria-label="复核反馈建议">
    <strong>{partById(item.partId)?.name} · {describe(item)}</strong>
    <p>规则会用于该部位所有姿势。追加后还需保存部位互动才生效。</p>
    <label>建议响应手势<select aria-label="建议响应手势" disabled={disabled} value={row.gesture}
      onChange={e => update({ ...row, gesture: e.target.value as PartGesture })}>
      {touches.map(id => <option key={id} value={id}>{gestures[id]}</option>)}
    </select></label>
    {previous.length > 0 && <div className="pr-source">
      <strong>{local.length ? '保留当前精灵的规则' : '复制并保留作者规则，此组将使用本只设置'}</strong>
      <ol>{previous.map(r => <li key={r.id}>{ruleSummary(r, options)}</li>)}</ol>
    </div>}
    <PartRuleForm row={row} options={options} disabled={disabled} update={update} />
    {error && <p role="alert">{error}</p>}
    <div className="pr-row">
      <button type="button" className="pr-primary" disabled={disabled || !!error}
        onClick={() => { if (!disabled && !error) append(next) }}>追加到规则草稿</button>
      <button type="button" onClick={cancel}>取消复核</button>
    </div>
  </section>
}
