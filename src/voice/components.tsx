import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import './components.css'

interface Catalog {
  version: string
  source: string
  model: string
  modelSource: string
  license: string
  diskBytes: number
  downloads: Array<{ bytes: number }>
}

interface Status {
  catalog: Catalog | null
  installed: boolean
  valid: boolean
}

const sizes = (bytes: number) => (bytes / 1_048_576).toFixed(1) + ' MiB'
const failures = {
  network: '连接下载源失败，请检查网络后重试。',
  timeout: '下载超时，请稍后重试。',
  unsupported: '此系统或架构暂不支持离线语音。',
  busy: '语音正在使用，请先结束录音或等待转写完成。',
  invalid: '文件完整性检查未通过，本次下载未启用。',
  cancelled: '已取消安装。',
}
function message(reason: unknown) {
  return typeof reason === 'string' && Object.hasOwn(failures, reason)
    ? failures[reason as keyof typeof failures] : '无法完成操作，请检查本机空间和权限。'
}

export function VoiceComponents() {
  const [status, setStatus] = useState<Status>()
  const [action, setAction] = useState('')
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState(false)
  const busy = useRef(false)
  const catalog = status?.catalog

  async function run(command: 'install_voice' | 'remove_voice' | 'voice_status') {
    if (busy.current) return
    busy.current = true
    setAction(command)
    setConfirm(false)
    setNotice('')
    try {
      if (command === 'install_voice') await invoke('install_voice')
      if (command === 'remove_voice') await invoke('remove_voice')
      setStatus(await invoke<Status>('voice_status'))
      if (command === 'remove_voice') setNotice('已移除组件，仍可使用键盘输入。')
    } catch (reason) {
      setNotice(message(reason))
    } finally {
      busy.current = false
      setAction('')
    }
  }

  return <details className="voice-components" onToggle={event => {
    if (event.currentTarget.open && !status) void run('voice_status')
  }}>
    <summary>离线语音组件{status?.valid && ' · 已安装'}</summary>
    <section aria-label="离线中文转写">
      <div className="voice-head">
        <strong>中文语音转文字</strong>
        <span>{action === 'voice_status' ? '检查中…' : status?.valid ? '已通过校验' :
          status?.installed ? '组件损坏' : status ? '未安装' : '未检查'}</span>
      </div>
      <p>按住话筒才请求录音。转写在本机完成，默认回到原精灵的输入框。安装时需要联网，录音不会上传或保存。</p>
      {catalog && <>
        <div className="voice-space">下载 {sizes(catalog.downloads.reduce((n, file) => n + file.bytes, 0))}
          <span>安装后 {sizes(catalog.diskBytes)}</span></div>
        <details className="voice-meta">
          <summary>来源与许可 · sherpa-onnx {catalog.version}</summary>
          <p>{catalog.source}</p>
          <p>{catalog.model}</p>
          <p>{catalog.modelSource}</p>
          <p>{catalog.license}</p>
          <p>安装时校验下载内容与解包文件的 SHA-256。仅从固定来源下载。</p>
        </details>
      </>}
      {status && !catalog && <p>{failures.unsupported} 可以继续打字。</p>}
      <div className="voice-install">
        {action === 'install_voice' ? <>
          <span>正在下载并校验…</span>
          <button onClick={() => void invoke('cancel_voice_install').catch(e => setNotice(message(e)))}>取消安装</button>
        </> : confirm ? <>
          <span>移除本机识别引擎和模型？</span>
          <button onClick={() => setConfirm(false)}>保留</button>
          <button onClick={() => void run('remove_voice')}>确认移除</button>
        </> : <>
          {catalog && !status?.valid && <button disabled={!!action} onClick={() => void run('install_voice')}>
            {status?.installed ? '重新下载安装' : '下载并安装'}</button>}
          {status?.installed && <button disabled={!!action} onClick={() => setConfirm(true)}>移除语音组件</button>}
          <button disabled={!!action} onClick={() => void run('voice_status')}>检查组件</button>
        </>}
      </div>
      {notice && <p role="status">{notice}</p>}
    </section>
  </details>
}
