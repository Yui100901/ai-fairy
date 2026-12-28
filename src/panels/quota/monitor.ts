import type { PetId } from '../../preview/model'
import type { QuotaApi, QuotaItem, Snapshot } from './api'
import { identity } from './ledger'

const interval = 5 * 60_000
// A disabled monitor may still have a read outstanding. Do not use its result
// (the binding may have changed), or start a second CLI while it is active.
const pending = new WeakMap<QuotaApi, Map<PetId, Promise<Snapshot>>>()
const errors = {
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

// One monitor per runtime, shared by all pets using it. Only fresh observations
// can trigger a reaction. A reset timestamp schedules a read, never a refill.
export function monitor(runtime: PetId, api: QuotaApi, callbacks: Callbacks) {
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
  let timer: number | undefined
  let stop: (() => void) | undefined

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
    due = now + (failures ? Math.min(6, 2 ** (failures - 1)) * interval : interval)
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

  function fail(reason: unknown) {
    const code = typeof reason === 'string' && Object.hasOwn(errors, reason)
      ? reason as keyof typeof errors : 'failed'
    if (code === 'signedOut' || code === 'stale' || code === 'subscriptionRequired' || code === 'selectionMissing') {
      latest = Date.now()
      change(null)
    } else if (code === 'restricted' || code === 'unsupported') {
      // Quota permission and ACP chat permission are independent.
      view = { busy: view.busy }
    } else if (code === 'disconnected' && account === null) {
      // A reconnect without a stable account must start another episode.
      callbacks.account(null)
    }
    failures = Math.min(4, failures + 1)
    update({ ...view, busy: false, error: errors[code] })
    next()
  }

  function accept(raw: Snapshot, push: boolean) {
    if (closed) return
    if (raw.runtime !== runtime || !Number.isSafeInteger(raw.observedAt) ||
        raw.observedAt < latest || raw.observedAt + interval < Date.now() ||
        (push && raw.observedAt === latest && account !== undefined && raw.accountRef !== account)) {
      if (!push) fail('invalid')
      return
    }
    const snapshot = clean(raw)
    latest = snapshot.observedAt
    revision++
    if (account !== snapshot.accountRef) change(snapshot.accountRef)
    if (!snapshot.items.some(i => i.remaining !== null)) {
      if (!view.snapshot && snapshot.items.length) view = { busy: false, snapshot }
      fail('invalid')
      return
    }
    failures = 0
    update({ snapshot, busy: false })
    next()
    if (!document.hidden) callbacks.show(snapshot)
  }

  async function refresh() {
    if (closed || document.hidden || reading) return
    window.clearTimeout(timer)
    reading = true
    const ticket = revision
    update({ ...view, busy: true })
    try {
      while (calls.has(runtime)) {
        await calls.get(runtime)!.catch(() => {})
        if (closed || document.hidden || ticket !== revision) return
      }
      const request = api.read(runtime)
      calls.set(runtime, request)
      const snapshot = await request.finally(() => calls.delete(runtime))
      // A push received while reading supersedes this request, including its
      // failure. An old account's slow response must not replace the new one.
      if (!closed && ticket === revision) accept(snapshot, false)
    } catch (error) {
      if (!closed && ticket === revision) fail(error)
    } finally {
      reading = false
      schedule()
    }
  }

  function visible() {
    window.clearTimeout(timer)
    if (!document.hidden) void refresh()
  }
  function resumed() {
    if (Date.now() >= due) void refresh()
  }

  document.addEventListener('visibilitychange', visible)
  window.addEventListener('focus', resumed)
  if (api.watch) {
    void api.watch(value => accept(value, true)).then(off => {
      if (closed) off()
      else stop = off
    }).catch(() => { /* Scheduled reads remain available without push. */ })
  }
  void refresh()
  return { refresh, close() {
    closed = true
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('focus', resumed)
    stop?.()
  } }
}
