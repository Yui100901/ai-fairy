import { useEffect, useState } from 'react'
import type { CatalogSnapshot } from '../appearance/catalog'
import { permitted, reference } from '../runtime/single'
import type { Selection } from './export'

interface Props {
  read(): Promise<CatalogSnapshot>
  saved: string[]
  input: Selection
  patch(changes: Partial<Selection>): void
}

export function ActionPicker({ read, saved, input, patch }: Props) {
  const [opened, open] = useState(false)
  const [catalog, set] = useState<CatalogSnapshot>()
  const [error, fail] = useState('')
  const extras = input.extras ?? []
  const used = new Set([...saved, ...extras]).size
  useEffect(() => {
    if (!opened) return
    let current = true
    fail('')
    void read().then(next => { if (current) set(next) }).catch(reason => { if (current) fail(String(reason)) })
    return () => { current = false }
  }, [read, opened])
  return <details className="solo-actions" onToggle={e => open(e.currentTarget.open)}>
    <summary>单宠动作 · 快捷入口 {used}/4</summary>
    <p>保留已保存的快捷动作。可从已发布目录追加，也会检查台词和已启用的单宠规则。</p>
    {error ? <p role="alert">{error}</p> : !catalog ? <p>正在读取动作目录…</p> :
      <div className="solo-action-list">{catalog.items.map(item => {
        const id = reference(item)
        const inherited = saved.includes(id)
        const checked = inherited || extras.includes(id)
        const ready = permitted(item, 'shortcut')
        return <label key={id}>
          <input type="checkbox" checked={checked} disabled={inherited || !ready || (!checked && used >= 4)}
            onChange={e => patch({ extras: e.target.checked ? [...extras, id] : extras.filter(key => key !== id) })} />
          {item.name} · {item.sourceId} v{item.version}{inherited && ' · 已保存'}
          {!ready && <small>{item.reason || '无法用于单宠入口'}</small>}
        </label>
      })}</div>}
    <label><input type="checkbox" checked={!!input.removeUnavailable}
      onChange={e => patch({ removeUnavailable: e.target.checked })} />
      允许移除无法单独执行的快捷入口、台词动作和规则。保留台词文本，在清单中逐项核对。</label>
  </details>
}
