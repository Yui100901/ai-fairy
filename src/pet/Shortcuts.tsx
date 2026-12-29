import { useEffect, useState } from 'react'
import { onCatalogChanged, queryCatalog, type CatalogItem } from '../appearance/catalog'
import { permitted, reference, validReference } from '../runtime/single'
import { actionName, defaultShortcuts, maxShortcuts, shortcutIds, shortcuts } from './Play'
import './play.css'

interface Props {
  value?: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
  expanded?: boolean
  saveHint?: string
}

export function Shortcuts({ value, onChange, disabled, expanded, saveHint }: Props) {
  const selected = shortcuts(value)
  const [items, show] = useState<CatalogItem[]>()
  const [failed, fail] = useState(false)
  const [open, toggle] = useState(!!expanded)
  const [term, search] = useState('')
  const [browsing, browse] = useState(false)
  const loadCatalog = open && (browsing || selected.some(validReference))
  useEffect(() => {
    if (!loadCatalog) return
    let live = true
    let token = 0
    let dispose: (() => void) | undefined
    async function load() {
      const next = ++token
      try {
        const result = await queryCatalog({ entry: 'shortcut', slots: 1 })
        if (!live || next !== token) return
        show(result.items.filter(item => permitted(item, 'shortcut')))
        fail(false)
      } catch { if (live && next === token) fail(true) }
    }
    void load()
    void onCatalogChanged(load).then(off => { if (live) dispose = off; else off() }).catch(() => {})
    return () => { live = false; dispose?.() }
  }, [loadCatalog])
  const choices = new Map((items ?? []).map(item => [reference(item), item]))
  function checkbox(id: string, label: string, hint?: string) {
    const checked = selected.some(key => key === id)
    const blocked = disabled || (!checked && selected.length >= maxShortcuts)
    return <label key={id} className={checked ? 'chosen' : undefined} title={hint}>
      <input type="checkbox" checked={checked} disabled={blocked}
        onChange={() => onChange(checked ? selected.filter(k => k !== id) : [...selected, id])} />
      {label}
    </label>
  }
  const pinned = selected.filter(validReference)
  return (
    <details className="pet-shortcuts" open={open}
      onToggle={event => toggle(event.currentTarget.open)}>
      <summary>右键快捷动作 · {selected.length} / {maxShortcuts}</summary>
      <p>按勾选顺序显示，最多 {maxShortcuts} 项。取消勾选即可移除。{saveHint}</p>
      <div className="shortcut-list" role="group" aria-label="右键快捷动作">
        {shortcutIds.map(id => checkbox(id, actionName(id)))}
        {pinned.map(id => checkbox(id, choices.get(id)?.name ??
          (!items && !failed ? '读取中 · ' : '动作缺失或入口停用 · ') + id, id))}
      </div>
      {failed && <p role="alert">暂时无法读取动作库，已选引用仍会保留。</p>}
      <details className="shortcut-catalog" open={browsing} onToggle={event => browse(event.currentTarget.open)}>
        <summary>从动作库选择单宠动作</summary>
        {!items && !failed && <p>正在读取动作库…</p>}
        <input type="search" aria-label="检索快捷动作" placeholder="名称、标签或编号" value={term}
          onChange={event => search(event.target.value)} />
        <div className="shortcut-list" role="group" aria-label="可用单宠动作">
          {[...choices].filter(([id, item]) => !pinned.includes(id) &&
            [id, item.name, ...item.tags].join(' ').toLowerCase().includes(term.trim().toLowerCase()))
            .map(([id, item]) => checkbox(id, item.name + ' · ' + (item.sourceKind === 'builtin' ? '内置' : item.sourceId), id))}
        </div>
      </details>
      <button type="button" disabled={disabled} onClick={() => onChange([...defaultShortcuts])}>
        恢复默认动作
      </button>
    </details>
  )
}
