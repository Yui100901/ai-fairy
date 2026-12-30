import { useState } from 'react'
import type { Action } from '../appearance/actions'
import { bodies, readMapping, saveMapping, slots, type Mapping, type Slot } from './visual'

export function MappingPanel({ id }: { id: string }) {
  const [mapping, set] = useState(() => readMapping(id))
  const [saved, report] = useState<boolean>()
  function persist(next: Mapping) {
    const ok = saveMapping(id, next)
    if (ok) set(next)
    report(ok)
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
    <button type="button" onClick={() => persist({})}>恢复默认工作动作</button>
    {saved !== undefined && <p>{saved ? '本机设置已保存' : '无法保存，仍使用原动作'}</p>}
  </details>
}
