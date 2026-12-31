import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { metricDisplay, type Readings } from './display'
export { currentValue } from './display'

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
  grantRevision?: number
  metric: Metric
  scope: string
  unit: '%' | 'B' | 'B/s'
  sampledAt: number
  expiresAt: number
  status: 'ready' | 'warming' | 'offline' | 'missing' | 'denied' | 'unsupported' |
    'timeout' | 'disabled' | 'expired' | 'clock'
  value?: number
  usedBytes?: number
  totalBytes?: number
  reason?: string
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
    set(undefined)
    if (!key) return
    const metrics = key.split(',') as Metric[]
    const display = metricDisplay(metrics)
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    let id: number | undefined
    function refresh(incoming: Reading[] = []) {
      if (!active) return
      clearTimeout(timer)
      const now = Date.now()
      const { readings, deadline } = display(incoming, now)
      if (Number.isFinite(deadline)) timer = setTimeout(refresh, deadline - now)
      set({ key, readings })
    }

    function unavailable() {
      if (!active) return
      close()
      const now = Date.now()
      set({ key, readings: Object.fromEntries(metrics.map(m => [m, missing(m, now)])) })
    }
    function unwatch(watchId: number) {
      void invoke('unwatch_metrics', { watchId }).catch(() => {})
    }
    function wake() { refresh() }
    function hide(event: PageTransitionEvent) {
      if (event.persisted) return
      close()
      set(undefined)
    }
    function close() {
      if (!active) return
      active = false
      clearTimeout(timer)
      if (id !== undefined) unwatch(id)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('pagehide', hide)
    }
    if (!isTauri()) { unavailable(); return close }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('pagehide', hide)
    const events = new Channel<Reading[]>(refresh)
    void invoke<number>('watch_metrics', { metrics, events }).then(watchId => {
      if (active) id = watchId
      else unwatch(watchId)
    }, unavailable)
    return close
  }, [key])
  return snapshot?.key === key ? snapshot.readings : {}
}
