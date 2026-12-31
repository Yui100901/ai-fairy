import { localDeadline } from '../runtime/localDeadline'
import type { Metric, Reading } from './client'

// Protocol limits: three native sampling intervals, in milliseconds.
// Only the local display can carry a shortened lifetime. Preserve the wire
// timestamps for ordering, including after values have been discarded.
const limits: Record<Metric, number> = {
  download: 3000, upload: 3000, cpu: 9000, memory: 9000,
  gpu: 15_000, vram: 15_000, diskBusy: 15_000, diskUsed: 90_000, diskFree: 90_000,
}
const lifetime = Symbol()
type Display = Reading & { [lifetime]?: { start: number; until: number } }
export type Readings = Partial<Record<Metric, Display>>

export function currentValue(reading: Display | undefined, now = Date.now()) {
  if (reading?.status !== 'ready' || !Number.isFinite(reading.value)) return
  const valid = reading[lifetime]
  if ((valid?.start ?? reading.sampledAt) <= now && now < (valid?.until ?? reading.expiresAt)) return reading.value
}

function clear(item: Display, status = item.status, reason = item.reason): Display {
  const { value: _, usedBytes: _used, totalBytes: _total, ...rest } = item
  return { ...rest, status, reason }
}

function check(item: Reading, received: number, reason: string, remainingMs = 0) {
  if (import.meta.env.MODE === 'test') {
    const offsetMs = Number.isSafeInteger(item.sampledAt) ? item.sampledAt - received : null
    window.dispatchEvent(new CustomEvent('ai-fairy:metric-check', {
      detail: { metric: item.metric, status: item.status, offsetMs, remainingMs, reason },
    }))
  }
}

const native = new Set(['ready', 'warming', 'disabled', 'offline', 'missing', 'denied', 'unsupported', 'timeout'])

// One bounded cache per active Channel. Only the native owner can advance
// the grant revision. A change replays the snapshot of every requested field.
export function metricDisplay(metrics: readonly Metric[]) {
  let revision = 0
  let readings: Readings = {}
  // A rejected packet can replace the displayed status, never erase the
  // last consumed timestamp and let an older sample regain its value.
  const consumed = new Map<Metric, number>()
  return (incoming: Reading[], now: number) => {
    const next = { ...readings }
    for (const item of incoming) {
      if (!item || !Object.hasOwn(limits, item.metric) || !metrics.includes(item.metric) || !native.has(item.status)) continue
      const metric = item.metric
      const generation = item.grantRevision === undefined ? 0 : item.grantRevision
      if (!Number.isSafeInteger(generation) || generation < revision || generation > 0xffff_ffff) {
        check(item, now, 'revision')
        continue
      }
      const last = next[metric]
      const sameGrant = last && generation === (last.grantRevision ?? 0)
      const machine = metric === 'cpu' || metric === 'memory' || metric === 'download' || metric === 'upload'
      if ((machine && item.scope !== 'machine') ||
          (sameGrant && item.status !== 'disabled' && (last.scope !== item.scope || last.status === 'disabled'))) {
        check(item, now, 'scope')
        continue
      }
      revision = generation
      const sameDevice = last && last.scope === item.scope
      const rollback = last?.[lifetime] && now < last[lifetime].start
      if (!sameDevice || rollback || (!sameGrant && item.status !== 'ready')) consumed.delete(metric)
      if (sameDevice && !rollback && last.status !== 'clock' && item.status !== 'disabled' && item.status !== 'denied' &&
          item.sampledAt < last.sampledAt && (sameGrant || item.status === 'ready')) {
        check(item, now, 'stale')
        continue
      }
      if (item.status !== 'ready') {
        // Revocation is authoritative even if its wall clock moved backwards.
        next[metric] = clear(item)
        check(item, now, 'native')
        continue
      }
      if (sameDevice && last.sampledAt === item.sampledAt &&
          (last.status === 'ready' || last.status === 'expired' || last.status === 'clock')) {
        // A grant change unrelated to this device may replay the exact sample.
        // Never rebase the same sample a second time, even after local expiry.
        if (!sameGrant) next[metric] = { ...last, grantRevision: generation }
        check(item, now, 'duplicate', Math.max(0, (last[lifetime]?.until ?? now) - now))
        continue
      }
      if (item.sampledAt <= (consumed.get(metric) ?? -Infinity)) {
        check(item, now, 'stale')
        continue
      }
      const valid = localDeadline(item.sampledAt, item.expiresAt, now, limits[metric])
      if (!valid) {
        const expired = Number.isSafeInteger(item.sampledAt) && Number.isSafeInteger(item.expiresAt) &&
          item.sampledAt < item.expiresAt && item.expiresAt <= now
        if (expired) consumed.set(metric, item.sampledAt)
        next[metric] = expired ? clear(item, 'expired', '读数已过期') : clear(item, 'clock', '读数时间异常')
        check(item, now, expired ? 'expired' : 'clock')
      } else if (item.value === undefined || !Number.isFinite(item.value) || item.value < 0) {
        next[metric] = clear(item, 'missing', '读数缺失')
        check(item, now, 'missing')
      } else {
        consumed.set(metric, item.sampledAt)
        next[metric] = { ...item, [lifetime]: valid }
        check(item, now, 'accepted', valid.until - now)
      }
    }
    let deadline = Infinity
    for (const item of Object.values(next)) {
      if ((item.grantRevision ?? 0) < revision) {
        delete next[item.metric]
      } else if (item.status === 'ready') {
        const valid = item[lifetime]!
        if (now < valid.start) next[item.metric] = clear(item, 'clock', '读数时间异常')
        else if (now >= valid.until) next[item.metric] = clear(item, 'expired', '读数已过期')
        else deadline = Math.min(deadline, valid.until)
      }
    }
    readings = next
    return { readings, deadline }
  }
}
