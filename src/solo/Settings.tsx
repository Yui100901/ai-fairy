import { requestCleanup } from './Cleanup'
import { resetDockSettings } from '../pet/dock'
import { DockSettings } from '../pet/DockSettings'
import { useDiary } from '../calendar/runtime'
import { CalendarPanel } from '../calendar/Calendar'
import { profile } from './host'
import { LinkPanel } from './LinkPanel'
import { ServicesPanel } from './ServicesPanel'
import { useState } from 'react'
import { action, change, type Change, type Info } from './host'

export function Settings({ state }: { state: Info }) {
  const pet = profile(state)
  const diary = useDiary(state.key, pet.id)
  const { manifest, preferences: prefs, copies, status, shown, tray } = state
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [draftScale, preview] = useState<number>()
  const scale = draftScale ?? Math.round(prefs.scale * 100)
  const unavailable = status === 'future' || status === 'readOnly'
  const backup = typeof status === 'object' && status.damaged.backup

  async function run(task: () => Promise<void>) {
    if (waiting) return
    setWaiting(true)
    setError('')
    try { await task() }
    catch (err) { setError(typeof err === 'string' ? err : '操作失败，请重试。') }
    finally { setWaiting(false) }
  }
  const set = (value: Change) => void run(() => change(value))
  async function restoreDefaults() {
    await change({ restore: 'defaults' })
    try { resetDockSettings(pet.id) }
    catch { setError('其他桌面设置已恢复，但无法恢复屏幕边缘设置，请重试。') }
  }
  function commitScale() {
    if (draftScale !== undefined && draftScale / 100 !== prefs.scale) set({ scale: draftScale / 100 })
    preview(undefined)
  }
  return <main className="solo-panel" aria-label="本只设置">
    <div className="solo-identity">
      <div>
        <span>{shown ? '桌面陪伴中' : '已收起'} · {{ offline: '纯桌宠', ai: 'AI 桌宠', full: '完整独立版' }[manifest.preset]}</span>
        <h1>{manifest.pet.name}</h1>
      </div>
      <button className="solo-primary" disabled={waiting}
        onClick={() => void run(() => action(shown ? 'hide' : 'show'))}>{shown ? '收起本只' : '唤出本只'}</button>
    </div>
    {!tray && <p>系统托盘不可用。收起后可在此唤出，关闭设置也会自动唤出。</p>}
    {status === 'future' && <p role="alert">本机存档来自更高版本，仅可临时使用。</p>}
    {status === 'readOnly' && <p role="alert">本机存档不可写，部分设置无法保存。</p>}
    {typeof status === 'object' && <p role="alert">本机设置损坏。请在“关于”中恢复备份或默认值。</p>}
    {error && <p role="alert">{error}</p>}
    <fieldset disabled={waiting || unavailable || typeof status === 'object'}>
      <legend>桌面表现</legend>
      <label>大小
        <input type="range" min={50} max={500} step={5} value={scale}
          onChange={e => preview(Number(e.target.value))}
          onPointerUp={commitScale} onKeyUp={commitScale} onBlur={commitScale} />
        <output>{scale}%</output>
      </label>
      <label><input type="checkbox" checked={prefs.muted} onChange={e => set({ muted: e.target.checked })} />静音</label>
      <label><input type="checkbox" disabled={!state.canTopmost} checked={state.canTopmost && prefs.topmost}
        onChange={e => set({ topmost: e.target.checked })} />置顶显示</label>
      {!state.canTopmost && <p>兼容窗口不支持置顶。普通窗口仍会使用原来的设置。</p>}
      <label><input type="checkbox" disabled={!state.canThrough} checked={prefs.through}
        onChange={e => set({ through: e.target.checked })} />鼠标穿透</label>
      {prefs.through && <p>通过托盘的“找回精灵并解除穿透”恢复点击。</p>}
    </fieldset>
    <DockSettings id={pet.id} solo />
    <fieldset disabled={waiting}>
      <legend>临时分身</legend>
      <div className="solo-switch" role="group" aria-label="分身数量">
        {['仅原件', '加一只', '加两只'].map((name, extra) =>
          <button key={name} aria-pressed={copies.extra === extra}
            onClick={() => set({ copies: { ...copies, extra } })}>{name}</button>)}
      </div>
      {copies.extra > 0 && <div className="solo-switch" role="group" aria-label="分身模式">
        {(['sync', 'free'] as const).map(mode => <button key={mode} aria-pressed={copies.mode === mode}
          onClick={() => set({ copies: { ...copies, mode } })}>{mode === 'sync' ? '同步动作' : '自由动作'}</button>)}
      </div>}
      <p>分身共享一套声音和设置。重启后只保留原件。</p>
    </fieldset>
    {!unavailable && typeof status !== 'object' && <CalendarPanel diary={diary} pets={[pet]} />}
    {manifest.preset === 'full' && <LinkPanel surface={state.links} />}
    {(manifest.preset !== 'full' || state.services) && <ServicesPanel state={state} />}
    <details open={typeof status === 'object' || undefined}>
      <summary>关于与本机数据</summary>
      <h2>{manifest.program} · {manifest.edition}</h2>
      <p>运行时 {state.hostVersion} · 清单 v{manifest.version}</p>
      <h2>素材署名与授权</h2>
      {manifest.credits.map((line, i) => <p key={i}>{line}</p>)}
      <p>仅按素材原有条款使用。程序不授予额外分发许可。</p>
      <h2>本机设置 · {state.key.slice(0, 8)}</h2>
      <p>位置、大小和声音只保存在本机，恢复桌面默认值会保留本只的服务和私人资料。</p>
      {backup && <button disabled={waiting} onClick={() => set({ restore: 'backup' })}>恢复备份</button>}
      {confirm ? <div className="solo-actions">
        <button onClick={() => setConfirm(false)}>取消</button>
        <button disabled={waiting || unavailable} onClick={() => {
          setConfirm(false)
          void run(restoreDefaults)
        }}>确认恢复本只默认值</button>
      </div> : <button disabled={waiting || unavailable} onClick={() => setConfirm(true)}>恢复默认值</button>}
      <h2>清除本只私人资料</h2>
      <p>将关闭「{manifest.pet.name}」及其分身，重开本只确认窗。确认后清除服务、凭据、记忆、本机提醒、浏览数据和登录启动。另行导出的精灵和小屋不受影响。</p>
      <p>若未自动打开确认窗，请再次运行这份程序。</p>
      <button disabled={waiting} onClick={() => void run(() => requestCleanup(state.key))}>退出并前往清除确认</button>
    </details>
    <div className="solo-actions">
      <button disabled={waiting} onClick={() => void run(() => action('recall'))}>找回并重置位置</button>
      <button disabled={waiting} onClick={() => void run(() => action('quit'))}>退出本只</button>
    </div>
  </main>
}
