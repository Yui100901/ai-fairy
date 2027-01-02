import { useEffect, useState, type ReactNode } from 'react'

export function TabList<T extends string>({ tabs, active, select, label, prefix = '', className, dirty }: {
  tabs: readonly (readonly [T, string])[]
  active: T
  select: (id: T) => void
  label: string
  prefix?: string
  className: string
  dirty?: Partial<Record<T, boolean>>
}) {
  return <div className={className} role="tablist" aria-label={label}>
    {tabs.map(([id, title], index) => <button key={id} type="button" role="tab"
      id={'tab-' + prefix + id} aria-controls={prefix + id} aria-selected={active === id} tabIndex={active === id ? 0 : -1}
      data-dirty={dirty?.[id] ? 'true' : undefined}
      onClick={() => select(id)} onKeyDown={event => {
        const count = tabs.length
        const next = event.key === 'ArrowRight' ? (index + 1) % count
          : event.key === 'ArrowLeft' ? (index + count - 1) % count
          : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : undefined
        if (next === undefined) return
        event.preventDefault()
        select(tabs[next]![0])
        event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus({ preventScroll: true })
      }}>
      {title}
    </button>)}
  </div>
}

// Defer expensive or private content until it is requested, then keep its drafts across switches.
export function TabPanel({ selected, id, children, lazy = false, className }: {
  selected: boolean; id: string; children: ReactNode; lazy?: boolean; className: string
}) {
  const [visited, visit] = useState(!lazy)
  useEffect(() => { if (selected && !visited) visit(true) }, [selected, visited])
  return <div className={className} role="tabpanel" id={id} aria-labelledby={'tab-' + id}
    tabIndex={0} hidden={!selected}>
    {(selected || visited) && children}
  </div>
}
