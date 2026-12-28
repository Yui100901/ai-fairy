import { useEffect, useRef, useState } from 'react'
import type { QuotaApi, Snapshot } from '../panels/quota/api'
import type { Profile, Patch } from '../profiles/model'

type Props = {
  profile: Profile
  save: (profile: Profile, patch: Patch) => Promise<void>
  api?: QuotaApi
}
const errors = {
  selectionMissing: '指定的 DSH 程序已失效，请在本机 AI 检测中重选或恢复自动查找。',
  disconnected: 'DSH 已断开，请重新查询。',
  missing: '未找到 DSH 运行时，请检查安装或在诊断中选择受支持的本机入口。',
  pluginMissing: '未找到余额插件，请在 DSH 的 sdk-preset 中安装并启用 AI Fairy 余额插件。',
  signedOut: '账号未登录，请在 DSH 内登录后重试。',
  unsupported: '当前供应商或登录方式不支持查询 DeepSeek 钱包。',
  restricted: '余额权限受限，请检查 DSH 和余额插件开关。',
  network: '网络不可用，未读取余额。',
  stale: '查询结果已过期，请重新查询。',
  invalid: '余额刷新失败，DSH 或插件返回了无法识别的数据。',
  busy: 'DSH 正在执行另一项操作，请稍后重试。',
  timeout: '余额查询超时，请重试。',
}

export function DshPanel({ profile, save, api }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, show] = useState('')
  const enabled = !!profile.dshEnabled
  async function change(patch: Patch) {
    if (busy) return
    setBusy(true)
    show('')
    try { await save(profile, patch) }
    catch { show('未能更新 DSH，请检查设置后重试。') }
    finally { setBusy(false) }
  }
  return <details className="voice-components dsh-options">
    <summary>第三只精灵 · DSH{enabled ? ' · 已启用' : ''}</summary>
    <section aria-label="DSH 设置">
      <label><input type="checkbox" checked={enabled} disabled={busy}
        onChange={e => void change({ dshEnabled: e.target.checked })} />启用 DSH 精灵</label>
      <p>使用本机 dsh 的 SDK 预设。需单独检测权限，未通过隔离验证时只提供陪伴和本地演示。</p>
      {enabled && <>
        <label><input type="checkbox" disabled={busy} checked={!!profile.dshBalance}
          onChange={e => void change({ dshBalance: e.target.checked })} />允许使用 DeepSeek 余额插件</label>
        <p>需在 DSH 的 sdk-preset 中单独安装插件。仅在点击查询后请求余额，按钱包和币种分列。</p>
        {profile.dshBalance && api && <Wallet api={api} key={profile.generation}/>}
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  </details>
}

// The DSH wallet does not identify its owner. Never feed these results into
// access decisions, percentage thresholds, persistent ledgers or other pets.
function Wallet({ api }: { api: QuotaApi }) {
  const [snapshot, set] = useState<Snapshot>()
  const [status, show] = useState('')
  const pending = useRef(false)
  const serial = useRef(0)
  useEffect(() => {
    const clear = () => { serial.current++; pending.current = false; set(undefined); show('') }
    const hide = () => { if (document.hidden) clear() }
    document.addEventListener('visibilitychange', hide)
    return () => { serial.current++; document.removeEventListener('visibilitychange', hide) }
  }, [api])
  async function read() {
    if (pending.current) return
    pending.current = true
    const ticket = ++serial.current
    set(undefined)
    show('查询中…')
    try {
      const response = await api.read('dsh')
      if (ticket !== serial.current) return
      const keys = new Set<string>()
      if (response.runtime !== 'dsh' || response.accountRef != null || !Number.isSafeInteger(response.observedAt) ||
        !Number.isFinite(new Date(response.observedAt).valueOf()) ||
        !response.items.length || response.items.some(item => {
          const key = JSON.stringify([item.currency, item.group])
          if (keys.has(key)) return true
          keys.add(key)
          return item.unit !== 'currency' || !['充值钱包', '赠送钱包'].includes(item.group) ||
            !['CNY', 'USD'].includes(item.currency ?? '') ||
            item.remaining == null || !Number.isFinite(item.remaining)
        })) throw 'invalid'
      set(response)
      show('')
    } catch (reason) {
      if (ticket === serial.current) show(typeof reason === 'string' && Object.hasOwn(errors, reason)
        ? errors[reason as keyof typeof errors] : '余额刷新失败，请稍后重试。')
    } finally {
      if (ticket === serial.current) pending.current = false
    }
  }
  return <div className="dsh-wallet">
    <button disabled={pending.current} onClick={() => void read()}>查询当前钱包</button>
    {status && <p role="status">{status}</p>}
    {snapshot && <div role="status">
      <p>查询时的 DSH 账号 · {new Date(snapshot.observedAt).toLocaleString()} · 切换账号后请重新查询</p>
      {snapshot.items.map(item => <p key={item.group + '/' + item.currency}>
        {item.group} · {item.remaining} {item.currency}</p>)}
    </div>}
  </div>
}
