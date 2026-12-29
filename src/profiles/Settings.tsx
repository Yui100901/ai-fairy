import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Desktop } from '../desktop'
import './settings.css'

const destinations = [
  ['companions', '我的精灵'],
  ['demo', '动作演示'],
  ['play', '互动与旅行'],
  ['conversation', '对话设置'],
  ['voice', '语音设置'],
  ['alerts', '提醒与状态'],
  ['general', '通用设置'],
] as const
type Page = typeof destinations[number][0]

export function useHouseTabs(general: boolean) {
  const [page, select] = useState<Page>('companions')
  const active = page === 'general' && !general ? 'companions' : page
  const pending = useRef<HTMLElement | null>(null)

  // A shortcut can only focus its target once the hidden panel is visible.
  useLayoutEffect(() => {
    document.documentElement.scrollTop = 0
    const target = pending.current
    pending.current = null
    if (active === 'alerts' && target?.isConnected) {
      target.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: 'center' })
    }
  }, [active])

  function showAlerts(target: HTMLElement | null) {
    pending.current = target
    select('alerts')
  }
  return { active, select, showAlerts, general }
}

export function SettingsNavigation({ active, select, general }: ReturnType<typeof useHouseTabs>) {
  const tabs = destinations.filter(([id]) => id !== 'general' || general)
  return <div className="house-tabs" role="tablist" aria-label="小屋设置">
    {tabs.map(([id, title], index) => <button key={id} type="button" role="tab"
      id={'tab-' + id} aria-controls={id} aria-selected={active === id} tabIndex={active === id ? 0 : -1}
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

// Start service editors only on first visit. Preserve drafts, subscriptions
// and running tasks across switches without changing the desktop launch URL.
export function HousePanel({ active, id, children, lazy = false }: {
  active: Page; id: Page; children: ReactNode; lazy?: boolean
}) {
  const selected = active === id
  const [visited, visit] = useState(!lazy)
  useEffect(() => { if (selected && !visited) visit(true) }, [selected, visited])
  return <div className="house-panel" role="tabpanel" id={id} aria-labelledby={'tab-' + id}
    tabIndex={0} hidden={!selected}>
    {(selected || visited) && children}
  </div>
}

const mode = {
  desktop: '桌面模式', wayland: 'Wayland 兼容窗', uncomposited: 'X11 兼容窗', compatibility: '兼容窗',
}
export function SystemInfo({ host }: { host: Desktop }) {
  const [status, set] = useState<Awaited<ReturnType<NonNullable<Desktop['status']>>> | null>()
  useEffect(() => {
    let active = true
    void host.status?.().then(value => { if (active) set(value) }, () => { if (active) set(null) })
    return () => { active = false }
  }, [host])
  if (status === undefined) return null
  return <div className="system-info">
    <p>{status ? [mode[status.mode], status.tray ? '托盘已就绪' : '通过小屋管理',
      status.canPosition ? '支持窗口定位' : '位置由桌面管理'].join(' · ') : '无法读取桌面能力'}</p>
    <p>小窗无法操作时，完全退出后可用 <code>ai-fairy --compat</code> 打开兼容窗。收起精灵不会退出小屋。</p>
  </div>
}
