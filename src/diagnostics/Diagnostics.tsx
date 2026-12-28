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
  untested: '未检测', ready: '可用', missing: '未找到 CLI', failed: '检测失败',
  timeout: '检测超时', unsupported: '暂不支持', network: '网络异常',
  restricted: '账号或组织权限受限', quota: '额度受限',
  invalid: '未识别返回格式', signedOut: '需要登录', unverified: '隔离未验证，已关闭',
}
const logins = {
  unknown: '未确认', signedOut: '需要登录', chatgpt: 'ChatGPT', apiKey: 'API Key',
  other: '其他登录方式', signedIn: '已登录',
}

type Check = keyof typeof labels
export interface Report {
  accountRef: string | null
  version: string | null
  cli: Check
  transport: Check
  login: keyof typeof logins
  quota: Check
  chat: Check
  dsh?: { chatPreset: boolean; toolsDisabled: boolean; webDisabled: boolean; accountProvider: boolean; balancePlugin: boolean }
}

interface Props {
  dsh?: boolean
  running?: Partial<Record<Client['id'], boolean>>
  focus?: { runtime: Client['id']; serial: number }
  onProbe?: (runtime: Client['id']) => (report: Report) => boolean
  verified?: Partial<Record<Client['id'], boolean>>
}

function Row({ client, running, onProbe, verified }: {
  client: Client
  running?: boolean
  onProbe?: Props['onProbe']
  verified?: boolean
}) {
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function probe(metadata: boolean) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    setReport(undefined)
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
    ['CLI', report?.version ?? labels[report?.cli ?? 'untested']],
    [client.transport, labels[report?.transport ?? 'untested']],
    ['CLI 登录', logins[report?.login ?? 'unknown']],
    ['查询额度', client.id === 'dsh' && report?.quota === 'missing' ? '未安装余额插件' : labels[report?.quota ?? 'untested']],
    ['文字对话', labels[verified === false && report?.chat === 'ready' ? 'unverified' : report?.chat ?? 'unverified']],
  ] as const

  return (
    <section data-runtime={client.id} className="diagnostic-row" aria-label={client.name + ' 检测'} aria-busy={busy}>
      <h3>{client.name}</h3>
      <dl aria-live="polite">
        {rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
      {client.id === 'dsh' && report?.dsh && <p>
        {report.dsh.chatPreset ? 'Chat 预设' : '未确认 Chat 预设'} ·
        {report.dsh.toolsDisabled ? ' 工具已关闭' : ' 工具限制未确认'} ·
        {report.dsh.webDisabled ? ' 检索已关闭' : ' 检索限制未确认'}</p>}
      {report?.cli === 'missing' && <p>请检查系统 PATH。Windows 需要原生 exe。</p>}
      {report?.login === 'signedOut' && <p>请在官方 CLI 中登录后重试。</p>}
      {failed && <p role="alert">检测未完成，请稍后重试。</p>}
      <div className="diagnostic-buttons">
        <button disabled={busy} onClick={() => void probe(false)}>检测版本</button>
        <button disabled={busy || report?.cli !== 'ready'} onClick={() => void probe(true)}>
          {client.id === 'dsh' ? '检测预设与权限' : '检测登录与额度'}
        </button>
      </div>
    </section>
  )
}

export function Diagnostics({ dsh, running, focus, onProbe, verified }: Props) {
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
      <p>先检测版本。再点“检测登录与额度”会启动所选官方 CLI，可能联网读取当前登录和用量。检测不发送聊天内容，不修改模拟额度。</p>
      <div className="diagnostic-grid">
        {runtimes.filter(client => client.id !== 'dsh' || dsh).map(client => <Row key={client.id} client={client} running={running?.[client.id]}
          verified={verified?.[client.id]} onProbe={onProbe} />)}
      </div>
    </details>
  )
}
