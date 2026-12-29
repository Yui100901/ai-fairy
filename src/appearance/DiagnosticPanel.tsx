import { openChannel } from '../runtime/channel'
import { useEffect, useRef, useState } from 'react'
import type { PetId } from '../preview/model'
import { finishDiagnostics, readSamples, startDiagnostics } from './diagnostics'

const limit = 10 * 60_000

// Reuse the on-demand frame-count channel. No polling and no per-frame IPC.
export function diagnosticTarget(bus: BroadcastChannel, id: PetId) {
  let active: string | undefined
  let timer: number | undefined
  function cancel() {
    if (!active) return
    window.clearTimeout(timer)
    active = undefined
    return finishDiagnostics()
  }
  return {
    cancel,
    receive(data: { capture?: string; token?: string; windows?: PetId[] }) {
      const { capture, token, windows } = data
      if (!token || typeof token !== 'string') return
      if (capture === 'start' && Array.isArray(windows) && windows.includes(id)) {
        cancel()
        active = token
        startDiagnostics()
        // Bound orphaned captures when the main window vanishes unexpectedly.
        timer = window.setTimeout(cancel, limit)
      } else if (token === active && capture === 'finish') {
        bus.postMessage({ token, id, samples: cancel() })
      } else if (token === active && capture === 'cancel') cancel()
    },
  }
}

interface Capture { finish(): void; close(): void }

export function DiagnosticPanel({ open, channel }: { open: PetId[]; channel: string }) {
  const current = useRef<Capture | undefined>(undefined)
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState('')
  const [failure, setFailure] = useState<string>()
  useEffect(() => () => current.current?.close(), [])

  function start() {
    current.current?.close()
    setReport('')
    setFailure(undefined)
    const windows = [...new Set(open)]
    const replies = new Map<PetId, NonNullable<ReturnType<typeof readSamples>>>()
    let client: BroadcastChannel
    let token: string
    try {
      token = crypto.randomUUID()
      client = openChannel(channel)
    } catch {
      setFailure('当前环境不支持本地诊断。')
      return
    }
    let waiting = false
    const publish = () => {
      const rows = windows.flatMap(id => replies.get(id) ?? [])
      const targets = rows.map((row, index) => ({ target: index + 1, ...row }))
      setReport(JSON.stringify({ version: 1, missingWindows: windows.length - replies.size, targets }, null, 2))
    }
    let timer: number
    client.onmessage = ({ data }) => {
      if (!waiting || data?.token !== token || !windows.includes(data.id) || replies.has(data.id)) return
      const rows = readSamples(data.samples)
      if (!rows) return
      replies.set(data.id, rows)
      publish()
      if (replies.size === windows.length) capture.close()
    }
    const capture = {
      finish() {
        if (waiting) return
        waiting = true
        window.clearTimeout(timer)
        timer = window.setTimeout(capture.close, 5000)
        setRunning(false)
        publish()
        client.postMessage({ capture: 'finish', token })
      },
      close() {
        if (current.current !== capture) return
        current.current = undefined
        window.clearTimeout(timer)
        if (!waiting) client.postMessage({ capture: 'cancel', token })
        waiting = false
        client.close()
      },
    }
    current.current = capture
    timer = window.setTimeout(() => {
      capture.close()
      setRunning(false)
      setFailure('诊断已超时，本次数据已清除。')
    }, limit)
    client.postMessage({ capture: 'start', token, windows })
    setRunning(true)
  }

  return <section aria-label="本地渲染诊断">
    <p>仅本次已召唤的小窗。关闭面板取消，10 分钟自动失效。结果仅含匿名数值，不自动保存或上传。</p>
    {running ? <button type="button" onClick={() => current.current?.finish()}>结束诊断并查看结果</button>
      : <button type="button" disabled={!open.length} onClick={start}>开始本地渲染诊断</button>}
    {failure && <p role="status">{failure}</p>}
    {report && <>
      <p>等待窗口应答后复制结果。missingWindows 大于 0 表示缺测，null 表示未采集。资源估算不代表实测显存。</p>
      <textarea aria-label="匿名渲染诊断 JSON" rows={8} readOnly value={report} onFocus={e => e.currentTarget.select()} />
    </>}
  </section>
}
