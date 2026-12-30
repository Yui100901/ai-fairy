import { useLayoutEffect, useRef } from 'react'
import { validReference, type ActionRef } from '../runtime/single'
import type { Pose } from '../appearance/actions'
import { defaultShortcuts, isShortcut, maxShortcuts, shortcutFeedback, type Shortcut } from './shortcutCatalog'
export { actionName, defaultShortcuts, maxShortcuts, shortcutIds, type Shortcut } from './shortcutCatalog'

// Preserve user order. Empty is a deliberate choice, unlike a legacy profile.
export function shortcuts(ids?: string[]): (Shortcut | ActionRef)[] {
  if (!ids) return defaultShortcuts
  return [...new Set(ids)].filter((id): id is Shortcut | ActionRef =>
    isShortcut(id) || validReference(id)).slice(0, maxShortcuts)
}

export type Activity = Shortcut | 'pat' | 'tickle' | 'idle' | 'drag' | 'escape' | 'dizzy' | 'land' | 'body' | 'chat' | 'record'
type Feedback = { pose: Pose; action: string; message: string; ms?: number; toy?: boolean }
export const feedback: Record<Activity, Feedback> = {
  ...shortcutFeedback,
  idle: { pose: 'idle', action: 'idle', message: '' },
  pat: { pose: 'happy', action: 'touched', message: '好舒服呀…', ms: 1200 },
  tickle: { pose: 'happy', action: 'playing', message: '哈哈，好痒！', ms: 1200 },
  drag: { pose: 'happy', action: 'dragging', message: '飞起来啦！' },
  escape: { pose: 'happy', action: 'moving', message: '溜啦！', ms: 900 },
  dizzy: { pose: 'tired', action: 'tired', message: '晕乎乎的…', ms: 900 },
  land: { pose: 'happy', action: 'happy', message: '安全着陆！', ms: 900 },
  body: { pose: 'idle', action: 'idle', message: '双击身体可聊天', ms: 1800 },
  chat: { pose: 'idle', action: 'idle', message: '已在小屋打开对话', ms: 2200 },
  record: { pose: 'listening', action: 'listening', message: '聆听中…' },
}

// Move focus into each level, including when opened with Shift+F10.
export function Menu({ label, close, back, heading, children }: {
  back?: () => void
  label: string
  close: () => void
  heading: React.ReactNode
  children: React.ReactNode
}) {
  const group = useRef<HTMLDivElement>(null)
  const items = useRef<HTMLDivElement>(null)
  const previous = useRef(label)
  const focused = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    const panel = group.current!
    const returning = previous.current !== label && !back
    previous.current = label
    const target = (returning && panel.querySelector<HTMLButtonElement>('[data-manage]')) ||
      panel.querySelector<HTMLButtonElement>('button:not([disabled], .menu-close)') ||
      panel.querySelector('button')
    items.current!.scrollTop = 0
    target?.focus()
  }, [label, !!back])

  // A lookup may turn the focused placeholder into a missing, disabled
  // shortcut. Browsers otherwise drop keyboard navigation onto <body>.
  useLayoutEffect(() => {
    const panel = group.current!
    if (!focused.current?.disabled || !panel.contains(focused.current)) return
    const next = panel.querySelector<HTMLButtonElement>('button:enabled:not(.menu-close)')
    const target = next ?? panel.querySelector<HTMLButtonElement>('.menu-close')
    target?.focus()
  })

  function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const panel = event.currentTarget
    if (back && event.key === 'Backspace') {
      event.preventDefault()
      back()
      return
    }
    if (/^[1-4]$/.test(event.key)) {
      const button = panel.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${event.key}"]:enabled`)
      if (button) {
        event.preventDefault()
        if (!event.repeat) button.click()
      }
      return
    }
    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (i === -1) return
    const wrap = (n: number) => (n + buttons.length) % buttons.length
    let next: number
    switch (event.key) {
      case 'Home': next = buttons.findIndex(b => !b.classList.contains('menu-close')); break
      case 'End': next = buttons.length - 1; break
      case 'ArrowRight': next = wrap(i + 1); break
      case 'ArrowLeft': next = wrap(i - 1); break
      case 'Tab': next = wrap(i + (event.shiftKey ? -1 : 1)); break
      case 'ArrowDown':
      case 'ArrowUp': {
        // Use actual layout. Odd rows, diagnostics and narrow windows can
        // contain full-width buttons, so a fixed two-column stride fails.
        const dy = event.key === 'ArrowDown' ? 1 : -1
        const here = buttons[i]!.getBoundingClientRect()
        const rows = buttons.map((b, index) => {
          const r = b.getBoundingClientRect()
          return { index, y: dy * (r.top - here.top), x: Math.abs(r.left + r.width / 2 - here.left - here.width / 2) }
        }).filter(r => r.y > 1).sort((a, b) => a.y - b.y || a.x - b.x)
        next = rows[0]?.index ?? (dy > 0 ? 0 : buttons.length - 1)
        break
      }
      default: return
    }
    event.preventDefault()
    buttons[Math.max(0, next)]?.focus()
  }
  return (
    <div className="fairy-play-backdrop" onClick={event => {
      if (event.target === event.currentTarget) close()
    }}>
      <div className="fairy-play-options" role="group" aria-label={label} ref={group} onKeyDown={navigate}
        onFocus={event => { if (event.target instanceof HTMLButtonElement) focused.current = event.target }}>
        {heading}
        <div className="fairy-menu-items" ref={items}>{children}</div>
      </div>
    </div>
  )
}
