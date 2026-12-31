import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

export const extensions = { gpu: 'GPU 使用率', vram: '本地显存已用', diskBusy: '物理磁盘繁忙度' }
export type Extension = keyof typeof extensions
export type Metric = Extension | 'cpu' | 'memory' | 'diskUsed' | 'diskFree' | 'download' | 'upload'
export interface Device {
  metric: Extension
  label: string
  status: 'ready' | 'unsupported' | 'denied' | 'missing'
  id: string | null
  reason: string | null
}
export const listDevices = () => invoke<Device[]>('metric_devices')
export interface Volume { id: string; label: string }
export const readGrants = () => invoke<Permissions>('metric_permissions')
export const saveGrants = (permissions: Permissions) => invoke<Permissions>('set_metric_permissions', { permissions })
export const listVolumes = () => invoke<Volume[]>('metric_volumes')

export interface Permissions extends Partial<Record<Extension, string | null>> {
  revision: number
  cpu: boolean
  memory: boolean
  network: boolean
  volume: string | null
}

export interface Reading {
  metric: Metric
  scope: string
  unit: '%' | 'B' | 'B/s'
  sampledAt: number
  expiresAt: number
  status: 'ready' | 'warming' | 'offline' | 'missing' | 'denied' | 'unsupported' |
    'timeout' | 'disabled' | 'expired'
  value?: number
  usedBytes?: number
  totalBytes?: number
  reason?: string
}

type Readings = Partial<Record<Metric, Reading>>

/** Downstream consumers must check freshness at decision time too. WebView
 * timers can be suspended when the house is hidden or the machine sleeps. */
export function currentValue(reading: Reading | undefined, now = Date.now()) {
  return reading?.status === 'ready' && reading.sampledAt <= now && now < reading.expiresAt &&
    Number.isFinite(reading.value) ? reading.value : undefined
}

function missing(metric: Metric, now: number): Reading {
  return {
    metric, scope: metric.startsWith('disk') ? 'volume' : 'machine',
    unit: metric === 'diskFree' ? 'B' : metric === 'download' || metric === 'upload' ? 'B/s' : '%',
    sampledAt: now, expiresAt: now, status: 'missing', reason: '本机监控暂不可用',
  }
}

/** A view owns a channel, never an OS polling loop. The native hub shares
 * probes across views/windows and applies the house's grants to every push. */
export function useMetrics(requested: readonly Metric[]): Readings {
  const key = [...new Set(requested)].sort().join(',')
  const [snapshot, set] = useState<{ key: string; readings: Readings }>()
  useEffect(() => {
    if (!key) { set(undefined); return }
    const metrics = key.split(',') as Metric[]
    let readings: Readings = {}
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    let id: number | undefined
    function refresh(incoming: Reading[] = []) {
      if (!active) return
      clearTimeout(timer)
      const next = { ...readings }
      for (const item of incoming) next[item.metric] = item
      const now = Date.now()
      let deadline = Infinity
      for (const item of Object.values(next)) {
        if (item.status !== 'ready') continue
        if (currentValue(item, now) === undefined) {
          const { value: _, usedBytes: _used, totalBytes: _total, ...rest } = item
          next[item.metric] = { ...rest, status: 'expired', reason: '读数已过期' }
        } else deadline = Math.min(deadline, item.expiresAt)
      }
      if (Number.isFinite(deadline)) timer = setTimeout(refresh, deadline - now)
      readings = next
      set({ key, readings })
    }

    function unavailable() { refresh(metrics.map(m => missing(m, Date.now()))) }
    function unwatch(watchId: number) {
      void invoke('unwatch_metrics', { watchId }).catch(() => {})
    }
    function wake() { refresh() }
    function close() {
      if (!active) return
      active = false
      clearTimeout(timer)
      if (id !== undefined) unwatch(id)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('pagehide', close)
    }
    if (!isTauri()) { unavailable(); return close }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('pagehide', close)
    const events = new Channel<Reading[]>(refresh)
    void invoke<number>('watch_metrics', { metrics, events }).then(watchId => {
      if (active) id = watchId
      else unwatch(watchId)
    }, unavailable)
    return close
  }, [key])
  return snapshot?.key === key ? snapshot.readings : {}
}
