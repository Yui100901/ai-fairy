import { useEffect, useRef, useState } from 'react'
import type { HouseApi, HouseCloseMode, HouseCloseNotice } from '../desktop'

// The window can be minimized before the message is seen. Keep it available
// on return, without changing the active panel, focus or unsaved drafts.
export function CloseNotice({ api }: { api: HouseApi }) {
  const [notice, show] = useState<HouseCloseNotice>()
  useEffect(() => {
    let active = true
    let stop: (() => void) | undefined
    show(undefined)
    void api.watchCloseNotice(value => { if (active) show(value) }).then(off => {
      if (active) stop = off
      else off()
    }).catch(() => { /* Closing and restoring the window are native operations. */ })
    return () => { active = false; stop?.() }
  }, [api])
  if (!notice) return null
  return <div className="house-close-notice" role="status">
    <span>{notice === 'minimized'
      ? '刚才已将小屋最小化，AI 精灵仍在运行。可再次启动应用找回小屋。'
      : '无法收起或最小化窗口，小屋仍保持打开。可在通用设置中完全退出。'}</span>
    <button type="button" onClick={() => show(undefined)}>知道了</button>
  </div>
}

type Status = 'loading' | 'unavailable' | 'ready' | 'saving' | 'saved' | 'failed'

export function HouseCloseSettings({ api, tray }: { api: HouseApi; tray?: boolean }) {
  const [mode, select] = useState<HouseCloseMode>()
  const [status, report] = useState<Status>('loading')
  const [attempt, retry] = useState(0)
  const [quitFailed, warn] = useState(false)
  const generation = useRef(0)
  const saving = useRef(false)
  useEffect(() => {
    const current = ++generation.current
    saving.current = false
    select(undefined)
    report('loading')
    warn(false)
    void api.closeMode().then(value => {
      if (generation.current !== current) return
      if (value !== 'tray' && value !== 'quit') return report('unavailable')
      select(value)
      report('ready')
    }).catch(() => { if (generation.current === current) report('unavailable') })
    return () => { generation.current++ }
  }, [api, attempt])

  async function save(next: HouseCloseMode) {
    if (!mode || next === mode || saving.current) return
    const current = generation.current
    saving.current = true
    select(next)
    report('saving')
    try {
      await api.setCloseMode(next)
      if (generation.current === current) report('saved')
    } catch {
      if (generation.current === current) {
        select(mode)
        report('failed')
      }
    } finally {
      if (generation.current === current) saving.current = false
    }
  }

  async function quit() {
    if (!window.confirm('收起精灵并完全退出 AI 精灵？')) return
    const current = generation.current
    warn(false)
    try { await api.quit() }
    catch { if (generation.current === current) warn(true) }
  }

  return <section className="house-close">
    <fieldset disabled={!mode || status === 'saving'}>
      <legend>关闭精灵小屋时</legend>
      <label>
        <input type="radio" name="house-close" value="tray" checked={mode === 'tray'}
          aria-describedby="house-tray-info" onChange={() => void save('tray')} />
        {tray === undefined ? '收起小屋（默认）' : tray ? '最小化到系统托盘（默认）' : '最小化窗口（默认）'}
      </label>
      <p id="house-tray-info">
        {tray === false && <strong>当前系统托盘不可用。若最小化失败，小屋会保持打开。</strong>}
        {tray ? '从托盘可重新打开小屋。' : '可再次启动应用找回小屋。'}
        桌面精灵保持当前状态，提醒和跟随继续按设置运行。
      </p>
      <label>
        <input type="radio" name="house-close" value="quit" checked={mode === 'quit'}
          aria-describedby="house-quit-info" onChange={() => void save('quit')} />
        完全退出程序
      </label>
      <p id="house-quit-info">关闭小屋和所有桌面精灵，停止后台运行。</p>
    </fieldset>
    <div className="house-close-actions">
      {status === 'unavailable' ? <span role="alert">无法读取关闭设置。
        <button type="button" onClick={() => retry(n => n + 1)}>重新读取</button>
      </span> : status === 'failed' ? <span role="alert">保存失败，已恢复上次的关闭设置。请重试。</span> :
        <span role="status">{{ loading: '正在读取关闭设置…', ready: '选择后立即保存，对本机所有精灵生效。',
          saving: '正在保存…', saved: '已保存，下次关闭小屋时生效。' }[status]}</span>}
      <button className="house-quit" type="button" onClick={() => void quit()}>完全退出</button>
    </div>
    {quitFailed && <p role="alert">暂时无法退出程序，请重试。</p>}
  </section>
}
