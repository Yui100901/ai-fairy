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
  return (
    <details className="pet-shortcuts" open={expanded}>
      <summary>右键快捷动作 · {selected.length} / {maxShortcuts}</summary>
      <p>按勾选顺序显示，最多 {maxShortcuts} 项。取消勾选即可移除。{saveHint}</p>
      <div className="shortcut-list" role="group" aria-label="右键快捷动作">
        {shortcutIds.map(id => {
          const checked = selected.includes(id)
          const blocked = disabled || (!checked && selected.length >= maxShortcuts)
          return <label key={id} className={checked ? 'chosen' : undefined}>
            <input type="checkbox" checked={checked} disabled={blocked}
              onChange={() => onChange(checked ? selected.filter(k => k !== id) : [...selected, id])} />
            {actionName(id)}
          </label>
        })}
      </div>
      <button type="button" disabled={disabled} onClick={() => onChange([...defaultShortcuts])}>
        恢复默认动作
      </button>
    </details>
  )
}
