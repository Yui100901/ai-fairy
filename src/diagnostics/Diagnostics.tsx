import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import './diagnostics.css'

const runtimes = [
  { id: 'codex', name: 'Codex', transport: 'App Server' },
  { id: 'antigravity', name: 'Antigravity', transport: 'ACP' },
  { id: 'dsh', name: 'DSH', transport: 'SDK' },
] as const
type Client = (typeof runtimes)[number]

const labels = {
  selectionMissing: '指定程序已失效', untested: '未检测', ready: '可用', missing: '未找到 CLI', failed: '检测失败',
  disconnected: '运行时已断开', timeout: '检测超时', unsupported: '暂不支持', network: '网络异常',
  restricted: '账号或组织权限受限', quota: '额度受限',
  invalid: '未识别返回格式', signedOut: '需要登录', unverified: '隔离未验证，已关闭',
}
const sources = {
  desktop: '桌面版内置', local: '本机安装', path: '系统 PATH', manual: '手动指定',
}
const logins = {
  unknown: '未确认', signedOut: '需要登录', chatgpt: 'ChatGPT', apiKey: 'API Key',
  other: '其他登录方式', signedIn: '已登录',
}

type Check = keyof typeof labels
export interface Report {
  source?: keyof typeof sources | null
  accountRef: string | null
  version: string | null
  cli: Check
  transport: Check
  login: keyof typeof logins
  quota: Check
  chat: Check
  dsh?: { chatPreset: boolean; toolsDisabled: boolean; webDisabled: boolean; accountProvider: boolean; balancePlugin: boolean }
}

export function sessionReady(runtime: Client['id'], report: Report) {
  return report.cli === 'ready' && !!report.version && report.transport === 'ready' &&
    report.login === (runtime === 'codex' ? 'chatgpt' : 'signedIn') && report.chat === 'ready'
}

interface Props {
  dsh?: boolean
  running?: Partial<Record<Client['id'], boolean>>
  focus?: { runtime: Client['id']; serial: number }
  onSourceChange?: (runtime: Client['id']) => void
  onProbe?: (runtime: Client['id']) => (report: Report) => boolean
  verified?: Partial<Record<Client['id'], boolean>>
  quotaHints?: Partial<Record<Client['id'], { observedAt: number }>>
}

function Row({ client, running, onProbe, verified, onSourceChange, quotaHint }: {
  onSourceChange?: Props['onSourceChange']
  client: Client
  running?: boolean
  onProbe?: Props['onProbe']
  verified?: boolean
  quotaHint?: { observedAt: number }
}) {
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const [message, setMessage] = useState('')
  async function choose(clear: boolean) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    setMessage('')
    try {
      const changed = await invoke<boolean>('choose_runtime', { runtime: client.id, clear })
      if (!changed) return
      setReport(undefined)
      onSourceChange?.(client.id)
      setMessage((clear ? '已恢复自动查找。' : '已保存当前选择。') + '请重新检测或启用查询。')
    } catch (reason) {
      setMessage(reason === 'busy' ? '正在查额或检测，请稍后重试。'
        : reason === 'restricted' ? '没有访问或保存权限，请检查本机设置。'
        : clear ? '无法恢复自动查找，请稍后再试。'
        : '未更改设置。请选择对应的官方命令行程序，不能使用桌面窗口主程序。')
    } finally { setBusy(false) }
  }

  async function probe(metadata: boolean) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    setReport(undefined)
    setMessage('')
    const accept = onProbe?.(client.id)
    try {
      const next = await invoke<Report>('probe_runtime', { runtime: client.id, metadata })
      if (metadata && accept && !accept(next)) setFailed(true)
      else setReport(next)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const rows = [
    ['桌面程序', running == null ? '未检测' : running ? '运行中' : '未运行'],
    ['运行时来源', report?.source === 'desktop' && client.id === 'antigravity' ? 'IDE 配套程序'
      : report?.source ? sources[report.source] : '未确认'],
    ['CLI', report?.version ?? labels[report?.cli ?? 'untested']],
    [client.transport, labels[report?.transport ?? 'untested']],
    ['CLI 登录', logins[report?.login ?? 'unknown']],
    ['查询额度', client.id === 'dsh' && report?.quota === 'missing' ? '未安装余额插件' : labels[report?.quota ?? 'untested']],
    ['文字对话', labels[report?.chat === 'ready' && (verified === false || !sessionReady(client.id, report)) ? 'unverified' : report?.chat ?? 'unverified']],
  ] as const

  return (
    <section data-runtime={client.id} className="diagnostic-row" aria-label={client.name + ' 检测'} aria-busy={busy}>
      <h3>{client.name}</h3>
      {!report && quotaHint && <p className="diagnostic-quota-hint">
        自动查额已联通（最近成功 {new Date(quotaHint.observedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}），点击下方检测可核验版本与登录详情。
      </p>}
      <dl aria-live="polite">
        {rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
      {client.id === 'dsh' && report?.dsh && <p>
        {report.dsh.chatPreset ? 'Chat 预设' : '未确认 Chat 预设'} ·
        {report.dsh.toolsDisabled ? ' 工具已关闭' : ' 工具限制未确认'} ·
        {report.dsh.webDisabled ? ' 检索已关闭' : ' 检索限制未确认'}</p>}
      {client.id === 'antigravity' && report?.login === 'unknown' &&
        (report.transport === 'ready' || report.quota === 'ready') &&
        <p>ACP 握手和模型组额度均不能确认登录，文字对话保持关闭。</p>}
      {client.id === 'antigravity' && report?.quota === 'unsupported' &&
        <p>此版本或登录方式无法通过 agy usage 提供额度。请核对版本和账号类型。</p>}
      {client.id === 'antigravity' && report?.quota === 'ready' &&
        <p>已检测到模型组额度。请在“官方额度”中启用查询。</p>}
      {client.id === 'dsh' && report?.dsh?.balancePlugin && !report.dsh.accountProvider &&
        <p>已检测到余额插件。当前供应商不支持 DeepSeek 钱包。</p>}
      {client.id === 'dsh' && report?.dsh?.balancePlugin && report.dsh.accountProvider && report.quota === 'untested' &&
        <p>已检测到余额插件和 DeepSeek 账户服务。请在相应精灵的「设置 → 对话设置」中授权查询余额。</p>}
      {report?.cli === 'missing' && <p>未发现兼容的本机程序。请检查安装位置，或手动选择运行时。</p>}
      {report?.cli === 'selectionMissing' && <p>已暂停查询。请重选程序或恢复自动查找。</p>}
      {report?.login === 'signedOut' && <p>此运行时未识别到有效登录。请确认官方应用的账号和本机环境。</p>}
      {client.id === 'codex' && report?.login === 'apiKey' && <p>API Key 无法查询 ChatGPT 订阅额度。</p>}
      {client.id === 'codex' && report?.login === 'chatgpt' && report?.quota === 'ready' &&
        <p>已识别 ChatGPT 登录。请在“官方额度”启用查询，查看各周期剩余。</p>}
      {failed && <p role="alert">检测未完成，请稍后重试。</p>}
      <div className="diagnostic-buttons">
        <button disabled={busy} onClick={() => void probe(false)}>检测版本</button>
        <button disabled={busy || report?.cli !== 'ready'} onClick={() => void probe(true)}>
          {client.id === 'dsh' ? '检测预设与权限' : '检测登录与额度'}
        </button>
      </div>
      <details className="runtime-choice">
        <summary>指定程序或恢复自动查找</summary>
        <p>选择时会运行版本检查。请只选择信任的官方 {client.id === 'antigravity' ? 'agy' : client.id} 命令行程序。修改后会停用当前查询。</p>
        {client.id === 'dsh' && <p>Windows 可选 dsh.exe 或受支持的桌面版、npm 安装中的 dsh.cmd。只识别已知入口。</p>}
        {client.id === 'antigravity' && <p>可选 IDE 配套的 agy 或独立安装的 agy。</p>}
        <div className="diagnostic-buttons">
          <button disabled={busy} onClick={() => void choose(false)}>选择程序</button>
          <button disabled={busy} onClick={() => void choose(true)}>恢复自动查找</button>
        </div>
      </details>
      {message && <p role="status">{message}</p>}
    </section>
  )
}

export function Diagnostics({ dsh, running, focus, onProbe, verified, onSourceChange, quotaHints }: Props) {
  const details = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (!focus || !details.current) return
    details.current.open = true
    const button = details.current.querySelector<HTMLButtonElement>(
      '[data-runtime="' + focus.runtime + '"] button')
    button?.focus()
    button?.scrollIntoView?.({ block: 'center' })
  }, [focus])
  if (!isTauri()) return null
  return (
    <details className="diagnostics" ref={details}>
      <summary>本机 AI 检测</summary>
      <p>先检测版本，再检查登录和额度。Windows 会查找 Codex 桌面版和 Antigravity IDE 配套的运行时。检测可能联网，不发送聊天内容。</p>
      <div className="diagnostic-grid">
        {runtimes.filter(client => client.id !== 'dsh' || dsh).map(client => <Row key={client.id} client={client} running={running?.[client.id]}
          verified={verified?.[client.id]} onProbe={onProbe} onSourceChange={onSourceChange} quotaHint={quotaHints?.[client.id]} />)}
      </div>
    </details>
  )
}
