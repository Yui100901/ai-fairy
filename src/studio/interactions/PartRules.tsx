import { useEffect, useRef, useState } from 'react'
import type { Interactions, PartGesture, PartRule } from '../../appearance/partBindings'
import { PartManager } from './PartManager'
import { boundParts } from './partCatalogEditor'
import { PartRuleForm } from './PartRuleForm'
import { ReviewSuggestion, RuleSuggestions, type Suggestions } from './RuleSuggestions'
import {
  feedbackOptions, gestures, group, groupMode, partCatalog, ruleError, ruleSummary, sourceOf,
  tableError, uniqueRuleId, withGroup, type Choice,
} from './partRuleOptions'
import './partRules.css'

export interface PartRulesProps {
  value: Interactions
  author?: Interactions
  onChange: (next: Interactions) => void
  actions?: readonly Choice[]
  lines?: readonly Choice[]
  partIds?: readonly string[]
  disabled?: boolean
  onPendingChange?: (pending: boolean) => void
  suggestions?: Suggestions
}

type Mode = ReturnType<typeof groupMode>
type Draft = { mode: Mode; rows: PartRule[] }

function stripFeedback(row: PartRule) {
  if (!row.disabled) return row
  const next = { ...row }
  delete next.action
  delete next.lineId
  delete next.line
  delete next.emotion
  return next
}

export function PartRules({ value, author = {}, onChange, actions = [], lines = [], partIds,
  disabled, onPendingChange, suggestions }: PartRulesProps) {
  const parts = partCatalog(author, value)
  const marked = boundParts(author, value, partIds)
  const ids = new Set([...marked, ...parts.keys(), ...author.rules?.map(r => r.partId) ?? [],
    ...value.rules?.map(r => r.partId) ?? []])
  const [selected, select] = useState(() => [...ids][0] ?? 'head')
  const [gesture, setGesture] = useState<PartGesture>('tap')
  const [manager, manage] = useState(false)
  const [reviewing, review] = useState<Suggestions['items'][number]>()
  const [draft, edit] = useState<Draft>()
  const [index, show] = useState(0)
  const [notice, tell] = useState('')
  const partId = ids.has(selected) ? selected : [...ids][0] ?? 'head'
  const options = feedbackOptions(actions, lines)
  const local = group(value, partId, gesture)
  const original = group(author, partId, gesture)
  const source = sourceOf(parts, author, value, partId, gesture)
  const missing = source.rows.map(r => ruleError(r, options)).find(Boolean)
  const rows = draft?.rows ?? local
  const mode = draft?.mode ?? groupMode(local)
  const current = Math.max(0, Math.min(rows.length - 1, index))
  const row = rows[current]
  const usesLibrary = mode === 'custom' ? row?.lineId && !row.disabled :
    mode === 'author' && source.rows.some(r => r.lineId && !r.disabled)
  const offer = suggestions?.items.find(item => item === reviewing)
  const pending = !!draft || manager || !!offer
  const report = useRef(onPendingChange)
  useEffect(() => { report.current = onPendingChange })
  useEffect(() => { report.current?.(pending) }, [pending])
  useEffect(() => () => report.current?.(false), [])
  // A parent undo/restore may replace the entire underlying table. Never
  // apply a pending change to a different resource, group or author table.
  const snapshot = JSON.stringify([partId, gesture, value.parts, value.rules, author.parts, author.rules])
  useEffect(() => {
    edit(undefined)
    review(undefined)
    show(0)
    manage(false)
  }, [snapshot])

  const replacement: PartRule[] = mode === 'author' ? [] : mode === 'disabled' ? [{
    id: local[0]?.id ?? uniqueRuleId(author, value, rows), partId, gesture, disabled: true,
  }] : rows.map(stripFeedback)
  const next = withGroup(value, partId, gesture, replacement)
  const bad = replacement.findIndex(r => !!ruleError(r, options))
  const error = bad >= 0 ? '第 ' + (bad + 1) + ' 条 · ' + ruleError(replacement[bad]!, options) : tableError(author, next)

  function newRule(pending: PartRule[]): PartRule {
    return { partId, gesture, id: uniqueRuleId(author, value, pending) }
  }
  function changeMode(next: Mode) {
    let alternatives = rows
    if (next === 'custom' && groupMode(rows) !== 'custom') {
      const initial: PartRule[] = []
      if (groupMode(original) === 'custom') {
        for (const template of original) initial.push({ ...template, ...newRule(initial) })
      }
      alternatives = initial.length ? initial : [newRule([])]
    }
    edit({ mode: next, rows: alternatives })
    show(0)
    tell('')
  }
  function apply() {
    if (disabled || !draft || error) return
    onChange(next)
    edit(undefined)
    tell('本组已应用到草稿。')
  }
  if (offer && suggestions) return <ReviewSuggestion item={offer} value={value} author={author}
    options={options} disabled={disabled} cancel={() => review(undefined)} append={table => {
      suggestions.resolve(offer, table)
      review(undefined)
    }} />
  if (manager) return <section className="part-rules pr-stack" aria-label="管理部位">
    <PartManager initialId={partId} author={author} value={value} used={marked} disabled={disabled}
      onClose={() => manage(false)} onSave={(data, id) => {
        onChange(data)
        select(id)
        tell('部位已更新。')
        manage(false)
      }} />
  </section>

  return <section className="part-rules pr-stack" aria-label="部位反馈规则">
    {suggestions && suggestions.items.length > 0 && <RuleSuggestions {...suggestions} review={review}
      options={options} disabled={disabled || pending} />}
    <div className="pr-row">
      <strong>部位与手势</strong>
      <button type="button" disabled={!!draft || disabled} onClick={() => manage(true)}>管理部位</button>
    </div>
    <div className="pr-fields">
      <label>互动部位<select aria-label="互动部位" value={partId} disabled={!!draft}
        onChange={e => { select(e.target.value); tell('') }}>
        {[...ids].map(id => <option key={id} value={id}>{parts.get(id)?.name ?? '未命名'} · {id}
          {marked.has(id) ? '' : ' · 未标定'}</option>)}
      </select></label>
      <label>响应手势<select aria-label="响应手势" value={gesture} disabled={!!draft}
        onChange={e => { setGesture(e.target.value as PartGesture); tell('') }}>
        {Object.entries(gestures).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
    </div>
    <div className="pr-source">
      <strong>当前来源 · {source.label}</strong>
      {source.rows.length > 0 && <p>{ruleSummary(source.rows[0]!, options)}
        {source.rows.length > 1 && ' 等 ' + source.rows.length + ' 条'}</p>}
      {source.rows.length > 1 && <details>
        <summary>查看本组全部反馈</summary>
        <ol>{source.rows.map(r => <li key={r.id}>{ruleSummary(r, options)}</li>)}</ol>
      </details>}
      {!marked.has(partId) && <small>未找到此部位的直接标定。可以先配置规则，或由子部位回退到这里。</small>}
      {missing && <p role="alert">{missing}</p>}
    </div>
    <label>本组设置<select aria-label="本组设置" disabled={disabled} value={mode}
      onChange={e => changeMode(e.target.value as Mode)}>
      <option value="author">跟随作者</option>
      <option value="custom">当前精灵自定义</option>
      <option value="disabled">禁用</option>
    </select></label>
    {usesLibrary && (gesture === 'grip' || gesture === 'release') && <small>
      普通点击也可能选中这句台词和原音。要分开播放，可在「二维热区」关闭触摸、保留抓取，并给台词填入该热区编号。
    </small>}
    {mode === 'disabled' && <p>此部位的该手势不会通过父级重新触发反馈。</p>}
    {mode === 'author' && draft && <p>应用后移除此组覆盖，恢复作者设置和默认回退。</p>}
    {mode === 'custom' && row && <>
      {original.length > 0 && <p className="pr-notice">本组会覆盖作者对该部位和手势设置的 {original.length} 条规则。</p>}
      <div className="pr-row">
        <label className="pr-grow">反馈条目<select aria-label="反馈条目" value={current} onChange={e => show(Number(e.target.value))}>
          {rows.map((r, i) => <option key={i} value={i}>第 {i + 1} 条 · {ruleSummary(r, options)}</option>)}
        </select></label>
        <button type="button" disabled={disabled || rows.length >= 128} onClick={() => {
          edit({ mode, rows: [...rows, newRule(rows)] })
          show(rows.length)
        }}>新增条目</button>
        <button type="button" disabled={disabled || rows.length === 1} onClick={() => {
          edit({ mode, rows: rows.filter((_, i) => i !== current) })
          show(Math.max(0, current - 1))
        }}>删除条目</button>
      </div>
      <PartRuleForm row={row} options={options} disabled={disabled}
        update={item => edit({ mode, rows: rows.map((r, i) => i === current ? item : r) })} />
    </>}
    {draft && <>
      {error && <p role="alert">{error}</p>}
      <div className="pr-row">
        <button type="button" className="pr-primary" disabled={!!error || disabled} onClick={apply}>应用本组</button>
        <button type="button" onClick={() => { edit(undefined); show(0); tell('已放弃本组改动。') }}>放弃本组改动</button>
      </div>
    </>}
    <small role="status">{draft ? '正在编辑，应用本组后再切换部位或手势。'
      : notice || '这里展示配置来源。实际反馈仍受姿势、心情和冷却时间影响。'}</small>
  </section>
}
