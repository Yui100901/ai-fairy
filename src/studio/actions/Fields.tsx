import type { ActionId, ActionLibrary, AtomicAction, CompositeAction, EntryPoint } from '../../appearance/actionProtocol'
import { nextKey, useBuiltin, type Definition } from './builder'

export type Change<T> = (edit: (next: T) => void) => void

export function NumberField({ label, value, change, min = 0, max = 60_000, step = 1 }: {
  label: string; value: number; change: (value: number) => void; min?: number; max?: number; step?: number
}) {
  return <label>{label}<input aria-label={label} type="number" min={min} max={max} step={step} value={value}
    onChange={event => change(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : 0)} /></label>
}

const entryNames: Record<EntryPoint, string> = { demo: '演示', shortcut: '快捷动作', rule: '行为规则' }
const fallbacks = { 'core:idle': '待机', 'core:playing': '玩耍', 'core:happy': '开心', 'core:tired': '疲惫' }

export function ActionFields({ library, item, change }: {
  library: ActionLibrary
  item: AtomicAction | CompositeAction
  change: (edit: (item: AtomicAction | CompositeAction, library: ActionLibrary) => void) => void
}) {
  const slots = 'segments' in item ? item.slots : item.requiredSlots ?? 1
  const options = new Map<string, string>(Object.entries(fallbacks))
  for (const action of library.atoms) options.set(action.id, action.name)
  if ('segments' in item) for (const group of library.composites) {
    if (group.slots === slots) options.set(group.id, group.name)
  }
  options.delete(item.id)
  if (item.fallback && !options.has(item.fallback)) options.set(item.fallback, '待检查的引用')
  return <>
    <div className="fs-fields">
      <label>标签<input aria-label="标签" placeholder="用逗号分隔" value={item.tags.join('，')}
        onChange={event => change(next => {
          next.tags = event.target.value.split(/[，,]/).map(t => t.trimStart())
          if (!event.target.value) next.tags = []
        })} onBlur={() => {
          const clean = [...new Set(item.tags.map(t => t.trim()).filter(Boolean))]
          if (clean.join() !== item.tags.join()) change(next => { next.tags = clean })
        }} /></label>
      <label>失败替代<select aria-label="失败替代" value={item.fallback ?? ''}
        onChange={event => change((next, doc) => {
          const key = event.target.value as ActionId
          if (key) { next.fallback = key; useBuiltin(doc, key) } else delete next.fallback
        })}>
        <option value="">无替代</option>
        {[...options].map(([key, name]) => <option key={key} value={key}>{name} · {key}</option>)}
      </select></label>
    </div>
    <div className="fs-row" role="group" aria-label="可用入口">
      {(Object.keys(entryNames) as EntryPoint[]).map(key => <label key={key} className="fs-check">
        <input type="checkbox" checked={item.entries.includes(key)}
          disabled={key !== 'demo' && slots !== 1 && !item.entries.includes(key)}
          onChange={event => change(next => {
            next.entries = event.target.checked ? [...item.entries, key] : item.entries.filter(entry => entry !== key)
          })} />{entryNames[key]}</label>)}
      {'durationMs' in item && <label className="fs-check">
        <input type="checkbox" checked={!!item.broadcast} onChange={event => change(next => {
          if ('durationMs' in next) next.broadcast = event.target.checked
        })} />允许广播</label>}
    </div>
  </>
}

export function Markers({ atom, change }: { atom: AtomicAction; change: Change<AtomicAction> }) {
  const last = atom.markers.at(-1)?.atMs ?? -1
  return <section className="as-card">
    <div className="fs-row"><strong className="fs-grow">动作标记</strong>
      <button type="button" disabled={atom.markers.length >= 32 || last + 1 >= atom.durationMs}
        onClick={() => change(next => {
          const count = next.markers.length
          const preferred = count === 0 ? next.durationMs / 4 : count === 1 ? next.durationMs * .75 :
            (last + next.durationMs) / 2
          next.markers.push({ id: nextKey(next.markers, count === 1 ? 'receive' : 'release'),
            atMs: Math.max(last + 1, Math.floor(preferred)) })
        })}>添加动作标记</button></div>
    <p>双宠模板用前两个标记确定递出与接住的时刻。先设置标记，再为双方的精灵图或三维片段校准同名接点。无标记时按虚拟位置演示。</p>
    {atom.markers.map((marker, i) => <div key={i} className="as-fields">
        <label>标记编号<input aria-label={'动作标记编号 ' + (i + 1)} value={marker.id}
          onChange={event => change(next => { next.markers[i]!.id = event.target.value })} /></label>
        <NumberField label={'标记时间 ' + (i + 1) + '（毫秒）'} value={marker.atMs} max={atom.durationMs - 1}
          change={value => change(next => { next.markers[i]!.atMs = value })} />
        <button type="button" onClick={() => change(next => { next.markers.splice(i, 1) })}>移除标记</button>
      </div>)}
  </section>
}

export function Title({ item, hidden, change, hide }: {
  item: Definition; hidden: boolean; change: (name: string) => void; hide: (value: boolean) => void
}) {
  return <div className="fs-row">
    <label className="fs-grow">动作名称<input aria-label="动作名称" maxLength={80} value={item.name}
      onChange={event => change(event.target.value)} /></label>
    <label className="fs-check"><input type="checkbox" checked={hidden} onChange={event => hide(event.target.checked)} />从目录隐藏</label>
  </div>
}
