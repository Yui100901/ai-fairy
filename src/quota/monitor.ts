import type { Snapshot } from './api'

const interval = 5 * 60_000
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

export function message(code: string | null) {
  if (!code) return
  return Object.hasOwn(errors, code) ? errors[code as keyof typeof errors] : errors.failed
}

export interface View {
  reading?: number
  limits?: (number | null)[]
  snapshot?: Snapshot
  busy: boolean
  error?: string
}

export function validWallet(response: Snapshot) {
  const keys = new Set<string>()
  return response.runtime === 'dsh' && response.accountRef == null && Number.isSafeInteger(response.observedAt) &&
    Number.isFinite(new Date(response.observedAt).valueOf()) && response.items.length > 0 &&
    response.items.every(item => {
      const key = JSON.stringify([item.currency, item.group])
      if (keys.has(key)) return false
      keys.add(key)
      return item.unit === 'currency' && ['充值钱包', '赠送钱包'].includes(item.group) &&
        ['CNY', 'USD'].includes(item.currency ?? '') && item.remaining != null && Number.isFinite(item.remaining)
    })
}

export function fresh(view?: View): Snapshot | undefined {
  const now = Date.now()
  if (view?.busy || view?.error || !view?.snapshot || now >= view.snapshot.observedAt + interval) return
  const items = view.snapshot.items.filter(i => i.remaining !== null && (i.resetAt === null || i.resetAt > now))
  if (items.length) return { ...view.snapshot, items }
}
