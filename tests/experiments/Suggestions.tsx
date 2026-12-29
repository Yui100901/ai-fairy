import { useEffect, useState } from 'react'
import { change, decide, finish, initial, names, options, recall, samples, start, type Owner, type SampleId, type Topic } from './suggestionsEngine'

const owners: Owner[] = ['white', 'star']

export function Suggestions() {
  const [owner, select] = useState<Owner>('white')
  const [byPet, set] = useState(() => ({ white: initial('white'), star: initial('star') }))
  const [sample, choose] = useState<SampleId>('drink')
  const [edit, write] = useState('')
  const state = byPet[owner]
  const { candidate, pending } = state
  const confirmed = recall(state)
  const update = (next: typeof state) => set(all => ({ ...all, [owner]: next }))

  useEffect(() => {
    if (!pending) return
    // Deliberate delay to exercise late completion and cancellation by hand.
    const id = window.setTimeout(() => set(all => ({ ...all, [owner]: finish(all[owner], pending) })), 500)
    return () => window.clearTimeout(id)
  }, [pending, owner])

  return <section aria-label="记忆建议评估">
    <h2>记忆建议</h2>
    <p>仅使用预设合成问答和本地规则。未接入额外模型推理，每轮额外请求 0 次。刷新后全部清除。</p>
    <div className="actions" role="group" aria-label="选择精灵">
      {owners.map(name => <button key={name} aria-pressed={owner === name} onClick={() => {
        update(change(state, 'cancel'))
        select(name)
        write('')
      }}>{names[name]}</button>)}
    </div>
    <p>{names[owner]} · 模拟服务 {state.service} · 修订 {state.revision}</p>
    <div className="actions">
      <label><input type="checkbox" checked={state.memory}
      onChange={() => update(change(state, 'memory'))} />启用本页记忆</label>
      <label><input type="checkbox" disabled={!state.memory} checked={state.suggestions}
      onChange={() => update(change(state, 'suggestions'))} />开启这只精灵的本地建议</label>
    </div>
    <label>合成样例
      <select value={sample} onChange={e => {
        choose(e.target.value as SampleId)
        update(change(state, 'cancel'))
      }}>
        {Object.entries(samples).map(([id, row]) => <option key={id} value={id}>{row.title}</option>)}
      </select>
    </label>
    <p>用户 · {samples[sample].user}</p>
    <p>精灵 · {samples[sample].reply || '未完成'}</p>
    <button disabled={!!pending} onClick={() => { write(''); update(start(state, sample)) }}>回放本轮</button>
    {pending && <button onClick={() => update(change(state, 'cancel'))}>取消提炼</button>}
    <output aria-live="polite">{state.notice}</output>
    {candidate && <fieldset>
      <legend>候选 · {candidate.topic}</legend>
      <p>来源 · {names[owner]}收到的用户原句「{candidate.source}」</p>
      <p>{candidate.reason}</p>
      {candidate.previous && <p>原有内容 · {candidate.previous}</p>}
      <label>编辑候选
        <select value={edit || candidate.value} onChange={e => write(e.target.value)}>
          {options[candidate.topic].map(v => <option key={v} disabled={v === candidate.previous}>{v}</option>)}
        </select>
      </label>
      <button onClick={() => update(decide(state, candidate.ticket,
        candidate.previous ? 'replace' : 'confirm', edit || candidate.value))}>
        {candidate.previous ? '确认替换' : '确认记住'}
      </button>
      <button onClick={() => update(decide(state, candidate.ticket, 'ignore', ''))}>忽略</button>
    </fieldset>}
    <h3>本只可召回内容</h3>
    {!Object.keys(confirmed).length && <p>暂无可召回事实。</p>}
    {Object.entries(confirmed).map(([topic, value]) => <p key={topic}>{topic} · {value}
      <button onClick={() => update(change(state, topic as Topic))}>删除{topic}</button>
    </p>)}
    <div className="actions">
      <button disabled={!state.undo} onClick={() => update(change(state, 'undo'))}>撤销上次确认</button>
      <button onClick={() => update(change(state, 'clear'))}>清空本只记忆</button>
      <button onClick={() => update(change(state, 'switch'))}>换服务并清空模拟空间</button>
    </div>
  </section>
}
