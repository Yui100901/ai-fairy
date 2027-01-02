import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { HouseCloseSettings } from './HouseClose'
import type { Desktop, HouseApi } from '../desktop'
import { TabList, TabPanel } from './Tabs'
import './settings.css'

const destinations = [
  ['companions', '我的精灵'],
  ['demo', '动作演示'],
  ['play', '互动与旅行'],
  ['conversation', '对话设置'],
  ['work', '工作概览'],
  ['alerts', '提醒设置'],
  ['general', '通用设置'],
] as const
type Page = typeof destinations[number][0]

export function useHouseTabs(general: boolean) {
  const [page, setPage] = useState<Page>('companions')
  const [visitedGeneral, markGeneral] = useState(false)
  function select(next: Page) {
    if (next === 'general') markGeneral(true)
    setPage(next)
  }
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
  return { active, select, showAlerts, general, visitedGeneral }
}

export function SettingsNavigation({ active, select, general }: ReturnType<typeof useHouseTabs>) {
  const tabs = destinations.filter(([id]) => id !== 'general' || general)
  return <div className="house-tabs-wrap">
    <TabList className="house-tabs" label="小屋设置" tabs={tabs} active={active} select={select} />
  </div>
}

export function HousePanel({ active, id, children, lazy = false }: {
  active: Page; id: Page; children: ReactNode; lazy?: boolean
}) {
  return <TabPanel className="house-panel" id={id} selected={active === id} lazy={lazy}>{children}</TabPanel>
}

const mode = {
  desktop: '桌面模式', wayland: 'Wayland 兼容窗', uncomposited: 'X11 兼容窗', compatibility: '兼容窗',
}
export function SystemInfo({ host, house }: { host: Desktop; house?: HouseApi }) {
  const [status, set] = useState<Awaited<ReturnType<NonNullable<Desktop['status']>>> | null>()
  useEffect(() => {
    let active = true
    set(undefined)
    void host.status?.().then(value => { if (active) set(value) }, () => { if (active) set(null) })
    return () => { active = false }
  }, [host])
  return <>
    {status !== undefined && <div className="system-info">
      <p>{status ? [mode[status.mode], status.tray ? '托盘已就绪' : '通过小屋管理',
        status.canPosition ? '支持窗口定位' : '位置由桌面管理'].join(' · ') : '无法读取桌面能力'}</p>
      <p>小窗无法操作时，完全退出后可用 <code>ai-fairy --compat</code> 打开兼容窗。收起精灵不会退出小屋。</p>
    </div>}
    {house && <HouseCloseSettings api={house} tray={status?.tray} />}
  </>
}
