import { useEffect, useState } from 'react'
import type { Desktop } from '../desktop'

const destinations = [
  ['companions', '精灵'], ['conversation', '对话'], ['alerts', '提醒'], ['general', '通用'],
] as const

// Buttons keep the Tauri launch URL unchanged. The panels stay mounted so
// checking the desktop options cannot interrupt a conversation or a quota read.
export function SettingsNavigation() {
  return <nav className="settings-links" aria-label="小屋设置">
    {destinations.map(([id, title]) => <button key={id} aria-controls={id} onClick={() => {
      const section = document.getElementById(id)
      section?.focus({ preventScroll: true })
      section?.scrollIntoView?.({ block: 'start' })
    }}>{title}</button>)}
  </nav>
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
