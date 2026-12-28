import type { PetId } from '../../preview/model'
import type { QuotaApi, QuotaItem, Snapshot } from './api'
import { forget, historyFor, lifetime, opaque, remember } from './history'
import { identity } from './ledger'

const interval = 5 * 60_000
// A disabled monitor may still have a read outstanding. Do not use its result
// (the binding may have changed), or start a second CLI while it is active.
const pending = new WeakMap<QuotaApi, Map<PetId, Promise<Snapshot>>>()
const errors = {
  offline: '设备已离线', expired: '额度数据已过期，等待重新查询',
  selectionMissing: '指定程序已失效，请在本机 AI 检测中重选或恢复自动查找',
  subscriptionRequired: '当前登录无法读取 ChatGPT 订阅额度，请检查登录方式',
  missing: '未找到 CLI', unsupported: '当前登录方式或版本不支持查额',
  signedOut: '请先在官方程序中登录', restricted: '账号权限不足',
  invalid: '未取得有效额度', busy: '运行时忙碌', stale: '登录状态已变化',
  timeout: '查询超时', disconnected: '连接已断开', cancelled: '查询已取消',
  quota: '当前额度受限', network: '网络暂不可用', failed: '暂时无法查询',
}

export interface View {
  snapshot?: Snapshot
  busy: boolean
  error?: string
}

function clean(snapshot: Snapshot) {
  const unique = new Map<string, QuotaItem>()
  for (const item of snapshot.items) {
    if (!['percent', 'count', 'currency'].includes(item.unit)) continue
    const value = item.remaining
    const ok = value !== null && Number.isFinite(value) && value >= 0 &&
      (item.unit !== 'percent' || value <= 100) &&
      (item.unit !== 'count' || Number.isSafeInteger(value))
    const key = identity(item)
    if (unique.has(key) && !ok) continue
    unique.set(key, { ...item, remaining: ok ? value : null,
      resetAt: Number.isSafeInteger(item.resetAt) ? item.resetAt : null })
  }
  return { ...snapshot, items: [...unique.values()] }
}

interface Callbacks {
  account: (account: string | null) => void
  show: (snapshot: Snapshot) => void
  update: (state: View) => void
}

// Only a fresh, native account/read followed by a transient failure can
// authorize a disk lookup. A bare failure or an alias from a profile cannot.
function failure(reason: unknown) {
  if (reason && typeof reason === 'object' && 'reason' in reason && 'accountRef' in reason &&
      (reason.reason === 'network' || reason.reason === 'timeout' || reason.reason === 'disconnected') &&
      opaque(reason.accountRef)) {
    return { code: reason.reason, confirmed: reason.accountRef } as const
  }
  const code = typeof reason === 'string' && Object.hasOwn(errors, reason)
    ? reason as keyof typeof errors : 'failed'
  return { code, confirmed: undefined }
}

// One monitor per runtime, shared by all pets using it. Only fresh observations
// can trigger a reaction. A reset timestamp schedules a read, never a refill.
export function monitor(runtime: PetId, api: QuotaApi, callbacks: Callbacks) {
  const codex = runtime === 'codex'
  const calls = pending.get(api) ?? new Map<PetId, Promise<Snapshot>>()
  pending.set(api, calls)
  let view: View = { busy: false }
  let account: string | null | undefined
  let latest = -1
  let failures = 0
  let revision = 0
  let closed = false
  let reading = false
  let due = 0
  let queued = false
  let limitsAfter = 0
  let disconnected = false
  let timer: number | undefined
  let stop: (() => void) | undefined
  let detach: (() => void) | undefined

  function update(state: View) {
    view = state
    callbacks.update(view)
  }

  function schedule() {
    window.clearTimeout(timer)
    if (closed || document.hidden || reading) return
    timer = window.setTimeout(refresh, Math.max(0, due - Date.now()))
  }

  function next() {
    const now = Date.now()
    const poll = now + (failures ? Math.min(6, 2 ** (failures - 1)) * interval : interval)
    due = queued ? Math.min(due, poll) : poll
    if (codex && view.snapshot) due = Math.min(due, view.snapshot.observedAt + lifetime)
    for (const item of view.snapshot?.items ?? []) {
      if (item.resetAt !== null && item.resetAt > now) due = Math.min(due, item.resetAt)
    }
    schedule()
  }

  function change(next: string | null) {
    account = next
    view = { busy: view.busy }
    callbacks.account(next)
  }

  function revoke(replacement: string | null = null) {
    latest = Date.now()
    if (codex) forget()
    change(replacement)
  }

  function fail(reason: unknown, fromRead = false) {
    const { code, confirmed } = failure(reason)
    if (code === 'signedOut' || code === 'stale' || code === 'subscriptionRequired' || code === 'selectionMissing') {
      revoke()
    } else if (code === 'restricted' || code === 'unsupported') {
      // Quota permission and ACP chat permission are independent.
      if (codex) forget()
      view = { busy: view.busy }
    } else if (codex && confirmed) {
      if (account !== confirmed) change(confirmed)
      if (!view.snapshot) view = { busy: false, snapshot: historyFor(confirmed) }
    } else if (codex && api.observe && fromRead && code !== 'busy') {
      // The previous pipe is no longer authoritative. Keep a disk record
      // private until a fresh, matching identity can be confirmed.
      if (account !== undefined) change(null)
    } else if (code === 'disconnected' && account === null) {
      change(null)
    }
    const offline = (code === 'network' || code === 'timeout') && navigator.onLine === false
    queued = false
    failures = Math.min(4, failures + 1)
    update({ ...view, busy: false, error: errors[offline ? 'offline' : code] })
    next()
  }

  function accept(raw: Snapshot, push: boolean) {
    if (closed || document.hidden) return
    const now = Date.now()
    if (raw.runtime !== runtime || !Number.isSafeInteger(raw.observedAt) ||
        raw.observedAt < latest || raw.observedAt > now || raw.observedAt + interval < now ||
        (push && raw.observedAt === latest && account !== undefined && raw.accountRef !== account)) {
      if (!push) fail(raw.observedAt + interval < now ? 'expired' : 'invalid')
      return
    }
    const snapshot = clean(raw)
    latest = snapshot.observedAt
    revision++
    if (account !== snapshot.accountRef) {
      if (codex) forget()
      change(snapshot.accountRef)
    }
    if (!snapshot.items.some(i => i.remaining !== null)) {
      if (!view.snapshot && snapshot.items.length) view = { busy: false, snapshot }
      fail('invalid')
      return
    }
    if (codex && !push) remember(snapshot)
    failures = 0
    update({ snapshot, busy: false })
    next()
    if (!document.hidden) callbacks.show(snapshot)
  }

  async function refresh() {
    if (closed || document.hidden || reading) return
    window.clearTimeout(timer)
    reading = true
    // A fresh pipe may itself emit an initial limits notification. Bound
    // consecutive notification-driven launches even for a synchronous event.
    if (queued) limitsAfter = Date.now() + 15_000
    queued = disconnected = false
    const ticket = revision
    if (codex && view.snapshot && Date.now() - view.snapshot.observedAt >= lifetime) {
      forget()
      view = { busy: false, error: errors.expired }
    }
    update({ ...view, busy: true })
    try {
      while (calls.has(runtime)) {
        await calls.get(runtime)!.catch(() => {})
        if (closed || document.hidden || ticket !== revision) return
      }
      const request = api.read(runtime)
      calls.set(runtime, request)
      const snapshot = await request.finally(() => calls.delete(runtime))
      if (!closed && ticket === revision) accept(snapshot, false)
    } catch (error) {
      if (!closed && !document.hidden && ticket === revision) fail(error, true)
    } finally {
      reading = false
      schedule()
    }
  }

  // These notifications carry no trustworthy balance. Merge bursts, then
  // reread the login and every bucket. A changed login fences pending replies.
  function notified(kind: 'account' | 'limits' | 'disconnected', replacement?: string | null) {
    if (closed || document.hidden) return
    if (kind === 'disconnected') {
      if (disconnected) return
      disconnected = true
      queued = false
      revision++
      fail(kind)
      return
    }
    if (kind === 'account') {
      revision++
      revoke(replacement)
      update({ busy: reading })
      due = Date.now() + 350
    } else {
      if (disconnected || queued) return
      due = Math.max(Date.now() + 350, limitsAfter)
    }
    queued = true
    schedule()
  }

  function subscribe() {
    if (!codex || !api.observe || document.hidden || detach) return
    let active = true
    let off: (() => void) | undefined
    detach = () => { active = false; off?.() }
    void api.observe(kind => { if (active) notified(kind) }).then(stop => {
      if (!active) stop()
      else off = stop
    }).catch(() => { /* Manual reads and polling remain available. */ })
  }

  function pause() {
    window.clearTimeout(timer)
    detach?.()
    detach = undefined
    revision++
    queued = false
    due = 0
    update({ busy: false })
  }
  function visible() {
    if (document.hidden) return pause()
    subscribe()
    void refresh()
  }
  function resumed() {
    if (Date.now() >= due) void refresh()
  }
  function offline() {
    if (!document.hidden) fail('offline')
  }

  document.addEventListener('visibilitychange', visible)
  window.addEventListener('focus', resumed)
  window.addEventListener('offline', offline)
  window.addEventListener('online', refresh)
  if (api.watch) {
    void api.watch(value => {
      if (codex && api.observe) {
        // The chat channel also carries account changes. Revoke that chat
        // immediately, but use a fresh read for the complete quota.
        if (value.runtime !== runtime || !Number.isSafeInteger(value.observedAt) ||
            value.observedAt < latest || value.observedAt > Date.now() || value.observedAt + interval < Date.now()) return
        if (value.accountRef !== account && value.observedAt > latest) notified('account', value.accountRef)
        else notified('limits')
      } else accept(value, true)
    }).then(off => {
      if (closed) off()
      else stop = off
    }).catch(() => { /* Scheduled reads remain available without push. */ })
  }
  visible()
  return { refresh, close() {
    closed = true
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('focus', resumed)
    window.removeEventListener('offline', offline)
    window.removeEventListener('online', refresh)
    detach?.()
    stop?.()
  } }
}
