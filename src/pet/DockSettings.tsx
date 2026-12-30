import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import type { Desktop } from '../desktop'
import { supported, useDockSettings } from './dock'
import './dock.css'

const modes = { free: '自由放置', edge: '贴边驻留', peek: '边缘探头' }
type Status = Awaited<ReturnType<NonNullable<Desktop['status']>>>

export function DockSettings({ id, solo }: { id: string; solo?: boolean }) {
  const { value, update, failed, offer } = useDockSettings(id)
  const [enabled, enable] = useState(false)
  useEffect(() => {
    if (!isTauri()) return
    let live = true
    void invoke<Status>(solo ? 'solo_status' : 'desktop_status').then(status => {
      if (live) enable(supported(status))
    }).catch(() => {})
    return () => { live = false }
  }, [solo])
  return <fieldset className="dock-settings" disabled={!enabled}>
    <legend>屏幕边缘</legend>
    <label>驻留方式<select value={value.mode} onChange={e => update({ mode: e.target.value as keyof typeof modes })}>
      {Object.entries(modes).map(([mode, name]) => <option key={mode} value={mode}>{name}</option>)}
    </select></label>
    <label>驻留侧边<select value={value.side} onChange={e => update({ side: e.target.value as typeof value.side })}>
      <option value="auto">就近外沿</option>
      <option value="left">锁定左边</option>
      <option value="right">锁定右边</option>
    </select></label>
    <label>慢拖到外沿<select value={value.snap} onChange={e => update({ snap: e.target.value as keyof typeof modes })}>
      <option value="free">不吸附</option>
      <option value="edge">贴边驻留</option>
      <option value="peek">边缘探头</option>
    </select></label>
    <p>{enabled ? '仅本机，立即保存。探头时靠近展开，拖走解除驻留。按住 Shift 拖动可避免吸附。'
      : '当前窗口无法可靠定位或裁剪，请使用自由放置。'}</p>
    {enabled && offer && <p>已保留旧设置「不吸附」。慢拖到外沿时要自动探头吗？
      <button type="button" onClick={() => update({ snap: 'peek' })}>开启探头</button>
      <button type="button" onClick={() => update({ snap: 'free' })}>保持不吸附</button>
    </p>}
    {failed && <p role="alert">无法保存本机贴边设置</p>}
  </fieldset>
}
