import { useState } from 'react'
import { petLabel, type Profile } from '../profiles/model'
import { actionNames, type Action } from '../appearance/actions'
import { bodies, readMapping, saveMapping, slots, type Mapping, type Slot } from './visual'

export function MappingPanel({ id, roster = [] }: { id: string; roster?: Profile[] }) {
  const [source, choose] = useState('')
  const others = roster.filter(p => p.id !== id && p.enabled)
  const copy = others.some(p => p.id === source) ? readMapping(source) : undefined
  const [mapping, set] = useState(() => readMapping(id))
  const [saved, report] = useState<boolean>()
  const [conflict, warn] = useState(false)
  const changes = (Object.keys(copy ?? {}) as Slot[]).filter(key => copy?.[key] !== mapping[key])
  function persist(next: Mapping) {
    const stored = readMapping(id)
    if ((Object.keys(slots) as Slot[]).some(key => stored[key] !== mapping[key])) {
      warn(true)
      return
    }
    const ok = saveMapping(id, next)
    if (ok) set(next)
    report(ok)
    return ok
  }
  function assign(slot: Slot, atom: string) {
    const next = { ...mapping }
    if (atom) next[slot] = atom as Action
    else delete next[slot]
    persist(next)
  }
  return <details>
    <summary>工作动作映射</summary>
    <p className="follow-note">只影响这只精灵。按明确活动、并发档位、阶段的顺序选择动作。下一次状态更新生效，在动作演示中试播。</p>
    {(Object.keys(slots) as Slot[]).map(slot => <label key={slot}>{slots[slot]}
      <select value={mapping[slot] ?? ''} aria-label={slots[slot] + '动作'}
        onChange={e => assign(slot, e.currentTarget.value)}>
        <option value="">跟随默认</option>
        {bodies.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>)}
    {!!others.length && <details className="action-copy">
      <summary>复制工作表现</summary>
      <p>仅合并来源已指定的动作，保留本只联动授权和任务状态。</p>
      <label>工作表现来源<select value={copy ? source : ''} onChange={e => choose(e.target.value)}>
        <option value="">选择原件…</option>
        {others.map(p => <option key={p.id} value={p.id}>{petLabel(p, roster)}</option>)}
      </select></label>
      {copy && (changes.length ? <>
        <ul>{changes.map(slot => <li key={slot}>{slots[slot]} ·
          {mapping[slot] ? actionNames[mapping[slot]] : '默认'} → {actionNames[copy[slot]!]}</li>)}</ul>
        <button type="button" onClick={() => {
          if (persist({ ...mapping, ...copy })) choose('')
        }}>确认复制并立即保存</button>
      </> : <p>没有可合并的差异。</p>)}
    </details>}
    <button type="button" onClick={() => persist({})}>恢复默认工作动作</button>
    {conflict && <p role="alert">本只工作表现已在别处更改。
      <button type="button" onClick={() => { set(readMapping(id)); warn(false); report(undefined) }}>重新读取并核对工作表现</button>
    </p>}
    {!conflict && saved !== undefined && <p>{saved ? '本机设置已保存' : '无法保存，仍使用原动作'}</p>}
  </details>
}
