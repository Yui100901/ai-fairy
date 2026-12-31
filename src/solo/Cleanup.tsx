import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { action } from './host'
import { resetDockSettings } from '../pet/dock'

type Review = { key: string; name: string; program: string; edition: string; petId: string }
export const requestCleanup = (confirmed: string) => invoke<void>('solo_request_cleanup', { confirmed })
export const cleanupReview = () => invoke<Review | null>('solo_cleanup_review')

// Only this release's freshly verified owner can open this confirmation view.
export function Cleanup({ review }: { review: Review }) {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [started, setStarted] = useState(false)
  async function finish(erase: boolean) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      if (erase) {
        setStarted(true)
        // WKWebView may use the application's own store. Remove only our
        // named keys. The host handles the isolated WebView directory.
        localStorage.removeItem('ai-fairy:calendar:v1:' + review.key)
        resetDockSettings(review.petId)
      }
      await invoke('solo_finish_cleanup', { confirmed: review.key, erase })
    } catch (e) {
      setError(typeof e === 'string' ? e : '操作未完成，请检查本机存储后重试。')
      running.current = false
      setBusy(false)
    }
  }

  return <main className="solo-panel" aria-label="清除确认">
    <div><span>{review.program} · {review.edition} · 本机标识 {review.key.slice(0, 12)}</span>
      <h1>清除「{review.name}」的私人资料？</h1></div>
    <p>将撤销本只的登录启动，删除服务配置、系统凭据、人设和记忆、日历提醒、屏幕边缘设置、日志、缓存及本只的浏览数据。</p>
    <p>本机同一成品的所有副本共享这些资料。保留程序、桌面基本偏好、小屋和另行导出的同名精灵。其他设备和远端服务不受影响。</p>
    <p>清除后无法恢复，完成时会退出程序。</p>
    {started && !busy && <p>可能已完成部分清理，退出不会撤销已完成的操作。下次打开可重试。</p>}
    {error && <p role="alert">{error}</p>}
    <div className="solo-actions">
      {started ? <button disabled={busy} onClick={() => void action('quit').catch(() => setError('请关闭确认窗口后重试。'))}>稍后重试</button>
        : <button disabled={busy} onClick={() => void finish(false)}>取消并退出</button>}
      <button className="solo-erase" disabled={busy} onClick={() => void finish(true)}>
        {busy ? '处理中…' : started ? '重试清除' : '确认清除本只私人资料'}
      </button>
    </div>
  </main>
}
