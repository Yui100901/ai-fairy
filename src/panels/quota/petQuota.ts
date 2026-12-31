import { openChannel } from '../../runtime/channel'
import { useLayoutEffect, useState } from 'react'
import type { Visual } from '../../profiles/model'
import { amount, rows } from '../../quota/format'
import { fresh, type View } from '../../quota/monitor'

export interface PetLine { until?: number; label: string; value: string; low: boolean }
type TimedLine = PetLine & { until: number }
const lifetime = 300_000

// Never copy provider text, model names or account references to pet windows.
export function project(view?: View): TimedLine[] {
  const snapshot = fresh(view)
  if (!snapshot) return []
  return rows(snapshot).slice(0, 2).map((item, i) => {
    const window = /^(?:[1-9]\d? (?:天|小时|周|个月)|月度|账单月|MCP 月度|主要窗口|次要窗口|支出上限)$/.test(item.window)
      ? item.window : '额度 ' + (i + 1)
    const label = snapshot.runtime === 'dsh' ? (item.group === '充值钱包' ? '充值' : '赠送')
      : snapshot.runtime === 'antigravity' ? '模型组 ' + (i + 1) : window
    const value = amount({ ...item, currency: item.currency === 'CNY' || item.currency === 'USD' ? item.currency : null })
    return { label, value, low: item.unit === 'percent' && item.remaining! <= 20,
      until: Math.min(snapshot.observedAt + lifetime, item.resetAt ?? Infinity) }
  })
}

function connect(id: string, revision: number) {
  try { return openChannel('ai-fairy:quota:v1:' + id + '/' + revision) }
  catch { /* Do not query from an unsupported floating webview. */ }
}

export function usePublishQuota({ id, revision }: Visual, enabled: boolean, view?: View) {
  useLayoutEffect(() => {
    if (!enabled) return
    const channel = connect(id, revision)
    if (!channel) return
    const send = () => channel.postMessage(project(view))
    channel.onmessage = event => { if (event.data === 'ready') send() }
    send()
    return () => {
      channel.onmessage = null
      channel.postMessage([])
      channel.close()
    }
  }, [enabled, id, revision, view])
}

function valid(row: TimedLine) {
  return row && typeof row.label === 'string' && row.label.length <= 12 &&
    typeof row.value === 'string' && row.value.length <= 40 && typeof row.low === 'boolean' &&
    Number.isSafeInteger(row.until) && row.until > Date.now() && row.until <= Date.now() + lifetime
}

export function usePetQuota({ id, revision }: Pick<Visual, 'id' | 'revision'>, enabled = true): PetLine[] {
  const [lines, set] = useState<TimedLine[]>([])
  useLayoutEffect(() => {
    set([])
    if (!enabled) return
    const channel = connect(id, revision)
    if (!channel) return
    channel.onmessage = event => {
      const data = event.data
      if (Array.isArray(data)) set(data.slice(0, 2).filter(valid))
    }
    const ready = () => { if (!document.hidden) channel.postMessage('ready') }
    document.addEventListener('visibilitychange', ready)
    ready()
    return () => {
      document.removeEventListener('visibilitychange', ready)
      channel.onmessage = null
      channel.close()
    }
  }, [id, revision, enabled])
  useLayoutEffect(() => {
    if (!lines.length) return
    const timeout = window.setTimeout(() => set(old => old.filter(valid)),
      Math.max(0, Math.min(...lines.map(row => row.until)) - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [lines])
  return lines.filter(valid)
}
