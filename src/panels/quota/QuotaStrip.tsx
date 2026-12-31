import { invoke } from '@tauri-apps/api/core'
import { useLayoutEffect, useState } from 'react'
import { openChannel } from '../../runtime/channel'
import type { Visual } from '../../profiles/model'
import { usePetQuota, type PetLine } from './petQuota'
import './strip.css'

export function SummaryRows({ rows }: { rows: PetLine[] }) {
  return rows.slice(0, 2).map(({ label, value, low }, index) =>
    <div key={index} data-low={low || undefined}>
      <span>{label}</span><strong>余 {value}</strong>
    </div>)
}

type Identity = Pick<Visual, 'id' | 'revision'>
function taps({ id, revision }: Identity) {
  return openChannel('ai-fairy:quota-knock:v1:' + id + '/' + revision)
}

export function knockQuota(pet: Identity) {
  try {
    const channel = taps(pet)
    channel.postMessage('knock')
    channel.close()
  } catch { /* No new subscription or query on failure. */ }
}

// This unregistered surface cannot act as a pet. Subscribe to the already
// projected rows, never to the source adapter, settings or reminder engine.
export function QuotaStrip({ id, revision }: Identity) {
  const rows = usePetQuota({ id, revision })
  const until = Math.max(0, ...rows.map(row => row.until ?? 0))
  const [tapped, tap] = useState(false)
  useLayoutEffect(() => {
    const report = () => {
      if (document.hidden) tap(false)
      void invoke('quota_strip_ready', { until: document.hidden ? 0 : until }).catch(() => {})
    }
    report()
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [until])
  useLayoutEffect(() => {
    // Changing the rows' expiry retires the previous timer and its flash together.
    tap(false)
    if (!until) return
    let channel: BroadcastChannel
    try { channel = taps({ id, revision }) } catch { return }
    let timer: number | undefined
    channel.onmessage = event => {
      if (event.data !== 'knock' || document.hidden || until <= Date.now()) return
      tap(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => tap(false), 550)
    }
    return () => {
      window.clearTimeout(timer)
      channel.onmessage = null
      channel.close()
    }
  }, [id, revision, until])
  return until > Date.now() ? <div className="pet-quota quota-strip" data-tap={tapped || undefined}
    role="group" aria-label="固定额度条"><SummaryRows rows={rows} /></div> : null
}
