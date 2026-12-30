import { useRef, useState } from 'react'
import type { ChatService } from '../binding'
import { Commit } from './Commit'
import { endpoint, validateAddress, validateParams, type ConnectionTest, type ModelSettings, type ServiceInput } from './model'

export function keyState(s: ChatService, ready?: boolean) {
  if (s.auth === 'none') return '本机免密'
  if (ready === false || s.credentialState === 'missing') return '密钥不可用'
  return (s.credentialState === 'session' ? '仅本次' : '系统保管') + (ready ? ' · 已就绪' : ' · 待检查')
}

export function ServiceForm({ settings, initial, ready, lock, saved }: {
  settings: ModelSettings
  initial: ChatService
  ready?: boolean
  lock: (busy: boolean) => void
  saved: () => void
}) {
  const { credentialState, ...input } = initial
  const [service, set] = useState<ServiceInput>(input)
  const [secret, setSecret] = useState('')
  const [clear, setClear] = useState(false)
  const [sessionOnly, session] = useState(false)
  const [review, confirm] = useState(false)
  const [notice, notify] = useState('')
  const pending = useRef(false)
  const url = endpoint(service.baseUrl)
  const changed = url !== endpoint(initial.baseUrl) || service.auth !== initial.auth
  const held = credentialState === 'session' || credentialState === 'system'
  const canReuse = !changed && held && !clear
  const remove = clear || (held && changed && !secret)
  const problem = !service.name.trim() || !service.defaultModel.trim() ? '请填写服务名称和默认模型'
    : validateAddress(service) ?? validateParams(service)
  const test: ConnectionTest = { service, secret: secret || undefined, clear: remove, confirmed: true }
  function reset() {
    confirm(false)
    notify('')
  }
  function update(patch: Partial<ServiceInput>) {
    reset()
    if (patch.baseUrl != null || patch.auth) {
      setSecret('')
      setClear(false)
    }
    set({ ...service, ...patch })
  }

  async function check() {
    if (pending.current || problem || !settings.test) return
    pending.current = true
    lock(true)
    notify('正在测试连接…')
    try {
      await settings.test(settings.snapshot.chat?.revision ?? 0, test)
      notify('连接成功。未保存任何更改。')
    } catch (error) {
      const names: Record<string, string> = {
        credential: '密钥不可用', modelUnavailable: '模型不可用', rateLimited: '服务限流',
        timeout: '等待超时', network: '网络不可用', protocol: '响应格式错误', invalid: '服务配置无效',
        stale: '设置已被修改，请重新加载',
      }
      notify('连接失败 · ' + (typeof error === 'string' && Object.hasOwn(names, error) ? names[error] : '请检查地址、密钥和模型'))
    } finally {
      confirm(false)
      lock(false)
      pending.current = false
    }
  }

  return <div className="model-form">
    <strong>{service.revision === 0 ? '新增' : '编辑'} OpenAI 兼容服务</strong>
    <div className="model-grid">
      <label>服务名称<input maxLength={48} placeholder="例如 本机助手" value={service.name} onChange={e => update({ name: e.target.value })} /></label>
      <label>默认模型<input maxLength={160} placeholder="服务提供的模型 ID" value={service.defaultModel} onChange={e => update({ defaultModel: e.target.value })} /></label>
      <label>基础地址<input disabled={settings.preview} placeholder="http://127.0.0.1:8080/v1" value={service.baseUrl}
        onChange={e => update({ baseUrl: e.target.value })} maxLength={1024} /></label>
      <label>认证方式<select disabled={settings.preview} value={service.auth}
        onChange={e => update({ auth: e.target.value as ChatService['auth'] })}>
        <option value="none">本机免密</option><option value="bearer">Bearer 密钥</option>
      </select></label>
    </div>
    <p>仅本机回环地址可用 HTTP 或免密。远端服务需要 HTTPS 和独立密钥。</p>
    {url && <p>最终地址 · <bdi>{url}</bdi></p>}
    {service.auth === 'bearer' && <>
      <label>新密钥<input type="password" autoComplete="new-password" maxLength={2048} value={secret}
        placeholder={canReuse ? '留空保留原密钥' : '请填写当前地址的密钥'} onChange={e => {
          reset()
          setSecret(e.target.value)
          setClear(false)
        }} /></label>
      {canReuse && <p>{keyState(initial, ready)}</p>}
      {held && !changed && !secret && <label className="model-check"><input type="checkbox" checked={clear}
        onChange={e => { reset(); setClear(e.target.checked) }} />清除已保存的密钥</label>}
      {secret && <label className="model-check"><input type="checkbox" checked={sessionOnly}
        onChange={e => session(e.target.checked)} />仅本次使用，退出应用后失效</label>}
    </>}
    {changed && held && <p className="model-warning">目标已更改，保存时原密钥会被移除。</p>}
    <strong>回复参数</strong>
    <p>可选参数留空时不发送，精灵也无法单独覆盖。</p>
    <div className="model-grid">
      <label>默认回复上限（1–8192）<input type="number" min={1} max={8192} value={service.maxTokens ?? ''}
        onChange={e => update({ maxTokens: e.target.value === '' ? null : e.target.valueAsNumber })} /></label>
      <label>默认温度（0–2）<input type="number" min={0} max={2} step="any" value={service.temperature ?? ''}
        onChange={e => update({ temperature: e.target.value === '' ? null : e.target.valueAsNumber })} /></label>
    </div>
    <label className="model-check"><input type="checkbox" checked={service.enabled}
      onChange={e => update({ enabled: e.target.checked })} />启用模型服务</label>
    <label className="model-check"><input type="checkbox" checked={!!service.vision}
      onChange={e => update({ vision: e.target.checked })} />此服务支持图片输入（每张照片另行确认）</label>
    {problem && <p className="model-warning">{problem}</p>}
    {settings.test && <div className="model-review">
      {review && <p>将向 <bdi>{url}</bdi> 的 {service.defaultModel} 发送一次「请只回复 OK」。不附带聊天、人设或记忆，可能产生费用。</p>}
      <div className="model-actions">
        <button type="button" disabled={!!problem || (service.auth === 'bearer' && !canReuse && !secret)}
          onClick={() => review ? void check() : confirm(true)}>{review ? '确认测试一次' : '测试连接'}</button>
        {review && <button type="button" onClick={() => confirm(false)}>取消测试</button>}
      </div>
      {notice && <p role="status">{notice}</p>}
    </div>}
    <Commit settings={settings} label="保存服务" saved={saved} lock={lock} disabled={!!problem || review}
      edit={{ type: 'save', ...test, sessionOnly }} />
  </div>
}
