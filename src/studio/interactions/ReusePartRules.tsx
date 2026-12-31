import { useEffect, useRef, useState } from 'react'
import type { Interactions } from '../../appearance/partBindings'
import type { Profile } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import { boundParts } from './partCatalogEditor'
import { partById } from './parts'
import { feedbackOptions, gestures, group, partCatalog, ruleSummary, type Choice, type Feedback } from './partRuleOptions'
import { references, reuseGroup, savedGroups, type SavedGroup } from './partRuleTransfer'
import './partRules.css'

export interface ReusePartRulesProps {
  pet: Profile
  pack: Pack
  value: Interactions
  actions?: readonly Choice[]
  lines?: readonly Choice[]
  partIds?: readonly string[]
  packNames?: ReadonlyMap<string, string>
  disabled?: boolean
  onChange: (next: Interactions) => void
  onPendingChange?: (pending: boolean) => void
}

interface ReviewProps extends ReusePartRulesProps {
  source: SavedGroup
  options: Feedback
}

function destinationOptions(items: Map<string, string>) {
  return [...items].map(([id, label]) => <option key={id} value={id}>
    {id === label ? id : label + ' · ' + id}
  </option>)
}

function Review({ source, pack, options, value, onChange, disabled, partIds }: ReviewProps) {
  const author = pack.interactions ?? {}
  const parts = partCatalog(author, value)
  const known = partById(source.partId)
  const [partId, select] = useState(known?.id ?? '')
  const [moves, bindMove] = useState(new Map<string, string>())
  const [words, bindWord] = useState(new Map<string, string | { text: string }>())
  const refs = references(source.rows, options)
  const result = reuseGroup(source, partId, options, { moves, words }, author, value)
  const original = group(author, partId, source.gesture)
  const local = group(value, partId, source.gesture)
  const previous = local.length ? local : original
  const marked = boundParts(author, value, partIds)
  const target = parts.get(partId)
  const sameId = parts.get(source.partId)
  const sourceOptions = feedbackOptions([], [])
  for (const id of refs.moves) sourceOptions.moves.set(id, '原动作 ' + id)
  for (const id of refs.words) sourceOptions.words.set(id, '原台词 ' + id)
  const changed = result.rows?.flatMap((r, i) => {
    const from = source.rows[i]!.id
    return from === r.id ? [] : [from + ' → ' + r.id]
  })
  return <>
    {!known && <label>当前形象的部位
      <select aria-label="当前形象的部位" value={partId} onChange={e => select(e.target.value)}>
        <option value="">请指定对应部位</option>
        {[...parts.values()].filter(p => !source.part || p.base === source.part.base).map(p =>
          <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
      </select>
      <small>{sameId && source.part && source.part.base !== sameId.base ? '同编号部位的头身分类不同，请选择同类部位。'
        : sameId ? '当前形象有同编号的自定义部位，请核对含义。'
        : '当前形象缺少此自定义部位。可指定对应部位，或取消后到「管理部位」新增。'}</small>
    </label>}
    {[...refs.moves].map(id => <label key={id}>
      原动作 {id} · {options.moves.has(id) ? '有同编号动作，请重新指定' : '当前形象缺少此动作'}
      <select aria-label={'替换动作 ' + id} value={moves.get(id) ?? '@pending'}
        onChange={e => bindMove(new Map(moves).set(id, e.target.value))}>
        <option value="@pending" disabled>选择当前动作</option>
        <option value="">移除此动作</option>
        {destinationOptions(options.moves)}
      </select>
    </label>)}
    {[...refs.words].map(id => {
      const word = words.get(id)
      const set = (next: string | { text: string }) => bindWord(new Map(words).set(id, next))
      return <div key={id}>
        <label>原台词 {id} · {options.words.has(id) ? '有同编号台词，请核对内容' : '当前台词库缺少此条'}
          <select aria-label={'替换台词 ' + id} value={typeof word === 'object' ? '@write' : word ?? '@pending'}
            onChange={e => set(e.target.value === '@write' ? { text: '' } : e.target.value)}>
            <option value="@pending" disabled>选择当前台词</option>
            <option value="">移除此引用</option>
            <option value="@write">改用自写短句</option>
            {destinationOptions(options.words)}
          </select>
        </label>
        {typeof word === 'object' && <label>自写短句 · {[...word.text].length}/140
          <input aria-label={'自写短句 ' + id} value={word.text} onChange={e => set({ text: e.target.value })} />
        </label>}
      </div>
    })}
    <div className="pr-source">
      <strong>{result.rows && target ? pack.displayName + ' · ' + target.name : '来源规则'} · {gestures[source.gesture]}</strong>
      {target && !marked.has(partId) && <p>此部位尚未直接标定。加入后仍需绑定当前形象的热区或三维节点，或由子部位回退。</p>}
      {local.length > 0 ? <p className="pr-notice">将替换本只在该组的 {local.length} 条规则。</p>
        : original.length > 0 && <p className="pr-notice">将覆盖作者在该组的 {original.length} 条规则。</p>}
      {previous.length > 0 && <details>
        <summary>对照当前反馈</summary>
        <ol>{previous.map(r => <li key={r.id}>{ruleSummary(r, options)}</li>)}</ol>
      </details>}
      {!!changed?.length && <p>重名规则将改用新编号 · {changed.join('、')}</p>}
      <ol>{(result.rows ?? source.rows).map(r => <li key={r.id}>
        {ruleSummary(r, result.rows ? options : sourceOptions)} · 优先级 {r.priority ?? 0} · 权重 {r.weight ?? 1} · 冷却 {r.cooldownMs ?? 0} 毫秒
      </li>)}</ol>
    </div>
    {result.error && <p role="status">{result.error}</p>}
    <button className="pr-primary" type="button" disabled={disabled || !result.next}
      onClick={() => { if (!disabled && result.next) onChange(result.next) }}>
      {previous.length ? '确认替换并加入草稿' : '确认加入草稿'}
    </button>
  </>
}

export function ReusePartRules(props: ReusePartRulesProps) {
  const { pet, pack, value, actions = [], lines = [], disabled, onChange, onPendingChange, packNames } = props
  const sources = Object.entries(pet.partDesigns ?? {}).filter(([id, saved]) =>
    id !== pack.packId && saved.packId === id && saved.interactions.rules?.length)
  const [review, choose] = useState<{ owner: string; id: string; key: string }>()
  const owner = JSON.stringify([pet.id, pet.revision, pack.packId])
  const available = pet.enabled && pet.packId === pack.packId && sources.length > 0
  const pending = available && review?.owner === owner
  const report = useRef(onPendingChange)
  useEffect(() => { report.current = onPendingChange })
  useEffect(() => {
    if (!pending) return
    report.current?.(true)
    return () => report.current?.(false)
  }, [pending])
  useEffect(() => { if (!pending) choose(undefined) }, [pending])

  if (!available) return null
  const selected = sources.find(([id]) => id === review?.id)?.[1]
  const groups = savedGroups(selected?.interactions ?? {})
  const source = review && groups.get(review.key)
  return <section className="part-rules pr-stack" aria-label="跨形象复用反馈">
    {!pending ? <div className="pr-row">
      <button type="button" disabled={disabled} onClick={() => choose({ owner, id: '', key: '' })}>
        从其他形象复用规则
      </button>
    </div> : <>
      <fieldset className="pr-stack" disabled={disabled}>
        <legend>复用本只在其他形象中保存的规则</legend>
        <small>每次只加入一组反馈，保留当前形象的标定。加入后可撤销，保存后生效。</small>
        <div className="pr-fields">
          <label>来源形象<select aria-label="来源形象" value={selected?.packId ?? ''}
            onChange={e => choose({ owner, id: e.target.value, key: '' })}>
            <option value="">选择已保存的形象</option>
            {sources.map(([id]) => <option key={id} value={id}>
              {[pet.previousLook?.packId === id && '上个形象', packNames?.get(id), id].filter(Boolean).join(' · ')}
            </option>)}
          </select></label>
          <label>来源反馈组<select aria-label="来源反馈组" disabled={!selected} value={source ? review.key : ''}
            onChange={e => choose({ ...review, key: e.target.value })}>
            <option value="">选择部位和手势</option>
            {[...groups].map(([key, g]) => <option key={key} value={key}>
              {g.part?.name ?? '自定义部位'} · {g.partId} · {gestures[g.gesture]} · {g.rows.length} 条
            </option>)}
          </select></label>
        </div>
        {source && <Review {...props} source={source} options={feedbackOptions(actions, lines)}
          key={JSON.stringify([review.id, source, pack.interactions?.parts, pack.interactions?.rules,
            value.parts, value.rules, actions, lines])}
          onChange={next => { onChange(next); choose(undefined) }} />}
      </fieldset>
      <div className="pr-row"><button type="button" onClick={() => choose(undefined)}>取消复用</button></div>
    </>}
  </section>
}
