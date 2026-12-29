import { useLayoutEffect, useRef } from 'react'
import { validReference, type ActionRef } from '../runtime/single'
import type { Pose } from '../appearance/actions'

const choices = {
  ball: '抛球', snack: '吃零食', sleep: '打个盹',
  head: '摸摸头', spin: '转风车', jump: '蹦蹦跳',
  heart: '比个心', bubble: '吹泡泡', star: '摘星星',
}
export type Shortcut = keyof typeof choices
export const shortcutIds = Object.keys(choices) as Shortcut[]
export const defaultShortcuts: Shortcut[] = ['ball', 'snack', 'sleep']
export const maxShortcuts = 4
export const actionName = (id: Shortcut) => choices[id]

// Preserve user order. Empty is a deliberate choice, unlike a legacy profile.
export function shortcuts(ids?: string[]): (Shortcut | ActionRef)[] {
  if (!ids) return defaultShortcuts
  return [...new Set(ids)].filter((id): id is Shortcut | ActionRef =>
    Object.hasOwn(choices, id) || validReference(id)).slice(0, maxShortcuts)
}

export type Activity = Shortcut | 'pat' | 'tickle' | 'idle' | 'drag' | 'escape' | 'land' | 'body' | 'chat' | 'record'
type Feedback = { pose: Pose; action: string; message: string; ms?: number; toy?: boolean }
export const feedback: Record<Activity, Feedback> = {
  idle: { pose: 'idle', action: 'idle', message: '' },
  head: { pose: 'happy', action: 'touched', message: '再摸一下！', ms: 1800 },
  pat: { pose: 'happy', action: 'touched', message: '好舒服呀…', ms: 1200 },
  tickle: { pose: 'happy', action: 'playing', message: '哈哈，好痒！', ms: 1200 },
  ball: { pose: 'happy', action: 'playing', message: '看我接球！', ms: 2700, toy: true },
  snack: { pose: 'happy', action: 'playing', message: '真好吃！', ms: 2200, toy: true },
  sleep: { pose: 'sleep', action: 'sleep', message: '呼噜呼噜…' },
  spin: { pose: 'happy', action: 'playing', message: '起风啦！', ms: 2900, toy: true },
  jump: { pose: 'happy', action: 'playing', message: '跳得好高！', ms: 2300, toy: true },
  heart: { pose: 'happy', action: 'happy', message: '送你一颗心', ms: 2400, toy: true },
  bubble: { pose: 'listening', action: 'talking', message: '咕噜咕噜…', ms: 2800, toy: true },
  star: { pose: 'happy', action: 'done', message: '摘到一颗星！', ms: 2700, toy: true },
  drag: { pose: 'happy', action: 'dragging', message: '飞起来啦！' },
  escape: { pose: 'happy', action: 'moving', message: '溜啦！', ms: 900 },
  land: { pose: 'happy', action: 'happy', message: '安全着陆！', ms: 900 },
  body: { pose: 'idle', action: 'idle', message: '双击身体可聊天', ms: 1800 },
  chat: { pose: 'idle', action: 'idle', message: '已在小屋打开对话', ms: 2200 },
  record: { pose: 'listening', action: 'listening', message: '聆听中…' },
}

// Move focus into each level, including when opened with Shift+F10.
export function Menu({ label, close, back, children }: {
  back?: () => void
  label: string
  close: () => void
  children: React.ReactNode
}) {
  const group = useRef<HTMLDivElement>(null)
  const previous = useRef(label)
  useLayoutEffect(() => {
    const panel = group.current!
    const returning = previous.current !== label && !back
    previous.current = label
    const target = (returning && panel.querySelector<HTMLButtonElement>('[data-manage]')) ||
      panel.querySelector<HTMLButtonElement>('button:not([disabled], .menu-close)') ||
      panel.querySelector('button')
    panel.scrollTop = 0
    target?.focus()
  }, [label, !!back])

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
      <div className="fairy-play-options" role="group" aria-label={label} ref={group} onKeyDown={navigate}>
        {children}
      </div>
    </div>
  )
}
