import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import type { Builtin } from '../preview/model'
import { officialNames } from '../profiles/model'
import { sourceNames, type SourceId } from '../quota/api'
import { amount, rows } from '../quota/format'
import { capabilities } from './capabilities'
import { granted, type Change, type Links, type Surface } from './links'

const faults: Record<string, string> = {
  missing: '本机尚未配置此来源。', selectionMissing: '所选程序已失效，请在本机重新配置。',
  signedOut: '请先在原应用登录。', unsupported: '本机版本暂不受支持。',
  pluginMissing: '未找到已授权的余额插件。', restricted: '此来源尚未单独授权。',
  timeout: '本次读取超时。', network: '网络不可用。', busy: '来源忙碌，请稍后重试。',
}

function balance({ reading, fault, quota }: Surface) {
  if (reading) return '正在读取…'
  if (fault) return faults[fault] ?? '本次未取得额度。'
  if (!quota) return '尚未读取'
  const values = rows({ ...quota, accountRef: null }).map(item =>
    item.window + ' ' + (item.remaining === null ? '未知' : amount(item)))
  return (values.join(' · ') || '额度未知') + ' · ' + new Date(quota.observedAt).toLocaleTimeString()
}

const programs = Object.entries(officialNames)
const sources = Object.entries(sourceNames)
const failure = (reason: unknown) => typeof reason === 'string' ? reason : '本机联动暂不可用，仍可离线陪伴。'

export function LinkPanel({ surface }: { surface?: Surface }) {
  const [links, set] = useState<Links>()
  const [pending, wait] = useState(false)
  const [error, report] = useState('')
  const [app, chooseApp] = useState<Builtin>('codex')
  const [runtime, chooseRuntime] = useState<Builtin>('codex')
  const [source, chooseSource] = useState<SourceId>('codex')
  const reading = useRef(false)

  useEffect(() => {
    let active = true
    void invoke<Links>('solo_links').then(value => {
      if (!active) return
      set(value)
      if (value.provider !== 'unbound') chooseApp(value.provider)
      if (value.runtime) chooseRuntime(value.runtime)
      if (value.source) chooseSource(value.source)
    }).catch(reason => { if (active) report(failure(reason)) })
    return () => { active = false }
  }, [surface?.work?.generation])
  if (!links) return error ? <p role="alert">{error}</p> : <p>正在读取本只联动设置…</p>
  const { revision, offered, mode, login, code, selected } = links
  const work = granted(links, 'work')
  const quota = granted(links, 'quota')
  const chat = granted(links, 'chat')
  const active = capabilities.filter(c => granted(links, c))
  const current = surface ?? links.surface

  async function change(next: Change) {
    if (pending) return
    report('')
    wait(true)
    try {
      const value = await invoke<Links>('solo_link', { revision, change: next })
      set(value)
    } catch (reason) { report(failure(reason)) }
    finally { wait(false) }
  }
  async function refresh() {
    if (!quota || reading.current || current.reading) return
    reading.current = true
    report('')
    try {
      const value = await invoke<Links>('solo_quota', { revision })
      set(old => old && old.revision <= value.revision ? value : old)
    } catch (reason) { report(failure(reason)) }
    finally { reading.current = false }
  }

  return <fieldset className="solo-links" disabled={pending}>
    <legend>本机联动</legend>
    <p data-grants={active.join(' ') || 'none'}>各项单独授权。除登录启动外，退出后全部关闭。</p>
    {error && <p role="alert">{error}</p>}
    {offered.follow && <section>
      <h2>出场方式</h2>
      <label>关联程序
        <select value={app} disabled={mode === 'follow'} onChange={e => chooseApp(e.target.value as Builtin)}>
          {programs.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <p>跟随时只检测该程序是否运行。常驻和跟随会在全屏时暂时收起。</p>
      <div className="solo-switch">
        <button aria-pressed={mode === 'manual'} onClick={() => void change({ type: 'follow', mode: 'manual', provider: 'unbound' })}>手动</button>
        <button aria-pressed={mode === 'resident'} onClick={() => void change({ type: 'follow', mode: 'resident', provider: 'unbound' })}>常驻</button>
        <button aria-pressed={mode === 'follow'} onClick={() => void change({ type: 'follow', mode: 'follow', provider: app })}>允许跟随</button>
      </div>
      {mode === 'follow' && <div className="solo-actions">
        <button onClick={() => void change({ type: 'pick', clear: false })}>{selected ? '重新选择主程序' : '指定主程序'}</button>
        {selected && <button onClick={() => void change({ type: 'pick', clear: true })}>恢复自动识别</button>}
      </div>}
    </section>}
    {offered.autostart && <section>
      {login === 'unavailable' ? <p>当前路径或系统权限不支持登录启动。</p> : login === 'moved' ? <>
        <p>程序位置发生变化。确认后才会更新本只的启动项。</p>
        <div className="solo-actions">
          <button onClick={() => void change({ type: 'autostart', enabled: true, repair: true })}>按当前位置修复</button>
          <button onClick={() => void change({ type: 'autostart', enabled: false, repair: false })}>取消登录启动</button>
        </div>
      </> : <label><input type="checkbox" checked={granted(links, 'autostart')}
        onChange={e => void change({ type: 'autostart', enabled: e.target.checked, repair: false })} />登录系统时启动本只</label>}
    </section>}
    {offered.quota && <section>
      <label>额度来源
        <select value={source} disabled={quota} onChange={e => chooseSource(e.target.value as SourceId)}>
          {sources.map(([key, name]) => <option key={key} value={key} disabled={key === 'dsh'}>{name}{key === 'dsh' ? ' · 需独立插件' : ''}</option>)}
        </select>
      </label>
      <p>手动读取可能调用本机客户端或联网。成功后悬停查看，最长保留五分钟。</p>
      <label><input type="checkbox" checked={quota}
        onChange={e => void change({ type: 'quota', source: e.target.checked ? source : null })} />允许读取所选额度</label>
      {quota && <div className="solo-actions">
        <button disabled={current.reading} onClick={() => void refresh()}>读取一次</button>
        <span role="status">{balance(current)}</span>
      </div>}
    </section>}
    {offered.work && <section>
      <label>工作来源
        <select value={runtime} disabled={work} onChange={e => chooseRuntime(e.target.value as Builtin)}>
          {programs.filter(([key]) => key !== 'dsh').map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <p>仅接收本机脚本投递的状态，无法核实来源。审批和确认请回到原应用。</p>
      <label><input type="checkbox" data-link="work" checked={work}
        onChange={e => void change({ type: 'work', runtime: e.target.checked ? runtime : null })} />接收工作状态</label>
      {work && code && <p>本次接入码 <code>{code}</code> · 关闭后失效，请勿分享。</p>}
    </section>}
    {offered.chat && <section>
      <label><input type="checkbox" data-link="chat" checked={chat}
        onChange={e => void change({ type: 'chat', enabled: e.target.checked })} />启用聊天、记忆与语音设置</label>
      <p>联网服务仍需单独配置和授权。不会连接官方聊天客户端。</p>
    </section>}
  </fieldset>
}
