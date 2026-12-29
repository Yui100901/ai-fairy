import { useState } from 'react'
import { dshPet, pets, type Builtin } from '../preview/model'
import { appNames } from './model'
import type { useFollow } from './useFollow'

export function FollowPrograms({ follow }: { follow: ReturnType<typeof useFollow> }) {
  const [app, select] = useState<Builtin>('codex')
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const custom = follow.status?.custom?.[app]
  async function choose(clear: boolean) {
    if (busy) return
    lock(true)
    report('')
    try { await follow.setExecutable(app, clear) }
    catch {
      report(clear ? '未能恢复自动识别，请检查本机配置目录权限。'
        : '无法设置跟随程序。请选择对应的桌面主程序或 .app，确认配置目录可写。')
    } finally { lock(false) }
  }
  return <section className="follow-programs" aria-label="跟随程序路径">
    <h3>跟随程序路径</h3>
    <p>在本机识别已启动的软件，不会运行所选文件。更改立即应用于所有跟随该软件的精灵。</p>
    <div>
      <select aria-label="设置跟随程序路径" disabled={busy} value={app}
        onChange={e => { select(e.target.value as Builtin); report('') }}>
        {[...pets, dshPet].map(({ id }) => <option key={id} value={id}>{appNames[id]}</option>)}
      </select>
      <span role="status">{appNames[app]} · {custom ? '已指定主程序' : '自动识别安装位置'}</span>
      <button type="button" disabled={busy} onClick={() => void choose(false)}>选择桌面主程序</button>
      {custom && <button type="button" disabled={busy} onClick={() => void choose(true)}>恢复自动识别</button>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
