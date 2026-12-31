import { useState } from 'react'
import type { Interactions, Part } from '../../appearance/partBindings'
import { partById } from './parts'
import { partCatalog } from './partRuleOptions'
import { removalError, revisePart, type PartDraft } from './partCatalogEditor'

interface Props {
  author: Interactions
  value: Interactions
  used: ReadonlySet<string>
  initialId: string
  disabled?: boolean
  onSave: (data: Interactions, id: string) => void
  onClose: () => void
}

const empty = (base: Part['base']): Part => ({ id: '', name: '', base })

function Identity({ part, change, side = '', fixed }: {
  part: Part; change: (next: Part) => void; side?: string; fixed?: boolean
}) {
  return <div className="pr-fields">
    <label>{side}编号<input aria-label={side + '编号'} value={part.id} disabled={fixed} maxLength={64}
      placeholder={side ? 'ribbon-right' : 'ribbon-left'} onChange={e => change({ ...part, id: e.target.value })} /></label>
    <label>{side}名称<input aria-label={side + '名称'} value={part.name}
      placeholder={side ? '右发带' : '左发带'} onChange={e => change({ ...part, name: e.target.value })} /></label>
  </div>
}

export function PartManager({ author, value, used, initialId, disabled, onSave, onClose }: Props) {
  const parts = partCatalog(author, value)
  const custom = [...parts.values()].filter(p => !partById(p.id))
  const [selected, select] = useState(() => custom.find(p => p.id === initialId)?.id ?? '')
  const [draft, edit] = useState<PartDraft>()
  const [error, warn] = useState('')
  const existing = custom.find(p => p.id === selected)
  const original = author.parts?.find(p => p.id === selected)
  const override = value.parts?.find(p => p.id === selected)
  const blocked = override && !draft ? removalError(author, value, selected, used) : ''
  const fallback = { ...empty('body'), id: !parts.has(initialId) ? initialId : '' }
  const part = draft?.part ?? existing ?? fallback
  const candidates = [...parts.values()].filter(p => p.id !== part.id && p.base === part.base)
  const opposite = candidates.filter(p => !partById(p.id) && (!p.opposite || p.opposite === part.id))
  const other = draft?.other
  function update(part: Part, other?: Part) {
    warn('')
    edit({ creating: !existing, part, other })
  }
  function apply(reset = false) {
    if (disabled) return
    const result = revisePart(author, value, draft ?? { part, creating: !existing }, reset, used)
    if (!result.next) warn(result.error ?? '请检查自定义部位。')
    else onSave(result.next, part.id)
  }
  return <div className="pr-stack">
    <label>管理自定义部位 · {custom.length}/64
      <select aria-label="管理自定义部位" value={selected} disabled={!!draft} onChange={e => {
        select(e.target.value)
        warn('')
      }}>
        <option value="">新增自定义部位</option>
        {custom.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
      </select>
    </label>
    {original && <p className="pr-notice">作者已定义「{original.name}」。同编号修改会覆盖本只精灵的部位设置。</p>}
    <fieldset className="pr-stack" disabled={disabled}>
      <legend>{existing ? '编辑部位' : '新增部位'}</legend>
      <Identity part={part} fixed={!!existing} change={next => update(next, other)} />
      <div className="pr-fields">
        <label>基础分类<select aria-label="基础分类" value={part.base} onChange={e => {
          const base = e.target.value as Part['base']
          update({ ...part, base, parent: undefined, opposite: undefined }, other && { ...other, base })
        }}>
          <option value="head">头部</option><option value="body">身体</option>
        </select></label>
        <label>父级部位<select aria-label="父级部位" value={part.parent ?? ''}
          onChange={e => update({ ...part, parent: e.target.value || undefined }, other)}>
          <option value="">按基础分类回退</option>
          {candidates.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
        </select></label>
      </div>
      <label>配对部位<select aria-label="配对部位" value={other ? ':new' : part.opposite ?? ''}
        onChange={e => {
          const partner = e.target.value
          if (partner === ':new') update({ ...part, opposite: undefined }, empty(part.base))
          else update({ ...part, opposite: partner || undefined })
        }}>
        <option value="">不配对</option>
        <option value=":new">同时新增另一侧</option>
        {opposite.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
      </select></label>
      {other && <Identity part={other} side="另一侧" change={next => update(part, next)} />}
      <small>左右以角色自身为准。配对或解除配对会同时更新两侧。</small>
      {error && <p role="alert">{error}</p>}
    </fieldset>
    <div className="pr-row">
      <button type="button" className="pr-primary" disabled={!draft || disabled} onClick={() => apply()}>应用部位</button>
      {override && <button type="button" disabled={!!draft || !!blocked || disabled} onClick={() => apply(true)}>
        {original ? '恢复作者部位' : '移除部位定义'}
      </button>}
      <button type="button" onClick={onClose}>{draft ? '放弃部位改动' : '返回规则'}</button>
    </div>
    {blocked ? <small className="pr-notice">{blocked}</small> : override?.opposite && !original && !draft &&
      <small>移除后会解除配对，保留另一侧的定义。</small>}
  </div>
}
