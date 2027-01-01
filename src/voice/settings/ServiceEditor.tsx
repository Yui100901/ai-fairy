import { useState } from 'react'
import type { Speech } from '../speech'
import {
  needsConfirmation, resolveSpeech, validateService,
  type Change, type Service, type TtsConfig,
} from '../tts'
import { Audition, Destination } from './Audition'
import { HttpFields, serviceMaps, withMaps } from './HttpFields'
import { Parameters } from './Parameters'

export const kinds = { system: '系统 TTS', openai: 'OpenAI 兼容', http: '自定义 HTTP' }

function checkCredentials(service: Service, secret: string, clear: boolean, changed: boolean) {
  if (changed && service.credential && !secret && !clear) return '目标已改变，请替换密钥或明确清除旧凭据。'
  if (!secret) return
  if (service.kind === 'http' && !service.secretHeader) return '请为密钥指定敏感请求头。'
  if (secret.length > 2048 || /[^ -~]/.test(secret) || secret.trim() !== secret ||
    (service.kind === 'openai' && secret.includes(' '))) return '密钥格式不正确，请检查字符和空格。'
}

export function ServiceEditor({ config, initial, impact, credentialReady, speech, visible, save, cancel }: {
  config: TtsConfig
  initial: Service
  impact: string
  credentialReady?: boolean
  speech: Speech
  visible: boolean
  save: (config: TtsConfig, change: Change) => void
  cancel: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [maps, setMaps] = useState(() => serviceMaps(initial))
  const [confirmed, setConfirmed] = useState(false)
  const [secret, setSecret] = useState('')
  const [clear, setClear] = useState(false)
  const [sessionOnly, setSessionOnly] = useState(false)
  const { service, error } = withMaps(draft, maps)
  const { serviceId, kind } = service
  const old = config.services.find(s => s.serviceId === serviceId)
  const changed = !!old && (old.url !== service.url || old.secretHeader !== service.secretHeader)
  const disable = !!old?.enabled && !service.enabled
  const consent = needsConfirmation(service, old)
  const change: Change = { serviceId, confirmed, ...(clear ? { clear } : secret ? { secret, sessionOnly } : {}) }
  const next = { ...config, services: old ? config.services.map(s => s === old ? service : s) : [...config.services, service] }
  // A service audition uses only its own defaults, even if another service is
  // the global default. The actual save keeps the global selection untouched.
  const preview = { ...next, global: { serviceId } }
  const resolved = resolveSpeech(preview)
  const issue = error || validateService(service) || checkCredentials(service, secret, clear, changed) ||
    (service.audioPath === '' ? '请填写音频字段路径。' : '')
  const allowed = !issue && (!(consent || disable) || confirmed)

  function update(patch: Partial<Service>) {
    if ('url' in patch || 'secretHeader' in patch) {
      setSecret('')
      setClear(false)
    }
    if ('url' in patch || 'secretHeader' in patch || 'enabled' in patch) setConfirmed(false)
    if ('model' in patch && patch.model !== draft.model) {
      // A voice ID or style chosen for the previous model cannot be sent
      // to the new model without the user's explicit selection.
      const defaults = { ...draft.defaults }
      delete defaults.voice
      delete defaults.emotion
      delete defaults.instructions
      patch.defaults = defaults
    }
    setDraft(current => ({ ...current, ...patch }))
  }

  return <>
    <div className="tts-row tts-heading">
      <strong>{old ? '编辑' : '新增'} · {kinds[kind]}</strong>
      <button type="button" onClick={cancel}>取消编辑</button>
    </div>
    <div className="tts-grid">
      <label>服务名称
        <input type="text" value={service.name} onChange={e => update({ name: e.target.value })} />
      </label>
      <label className="tts-check">
        <input type="checkbox" checked={service.enabled} onChange={e => update({ enabled: e.target.checked })} />
        启用此服务
      </label>
    </div>
    {kind === 'system' ? <p>只使用本机离线音色，不需要密钥、麦克风或转写组件。</p> : <>
      <label>{kind === 'openai' ? 'Base URL' : '请求地址'}
        <input type="url" value={service.url ?? ''} spellCheck={false} autoComplete="off"
          placeholder={kind === 'openai' ? 'http://localhost:8091/v1' : 'https://example.com/speech'}
          onChange={e => update({ url: e.target.value })} />
      </label>
      {kind === 'openai' && <p>填写 API 前缀，程序会在末尾添加 /audio/speech。</p>}
      <div className="tts-grid">
        <label>模型 ID
          <input type="text" value={service.model ?? ''} placeholder={kind === 'http' ? '可选' : '填写服务端模型名'}
            onChange={e => update({ model: e.target.value })} />
        </label>
        <label>音频格式
          <select value={service.format} onChange={e => update({ format: e.target.value as Service['format'] })}>
            <option value="wav">WAV</option>
            <option value="mp3">MP3</option>
          </select>
        </label>
      </div>
      {old && old.model !== service.model && <p className="tts-warning">模型已更改，请重新选择默认音色和风格。</p>}
      {kind === 'openai' ? <div className="tts-row">
        <label className="tts-check">
          <input type="checkbox" checked={!!service.speed} onChange={e => update({ speed: e.target.checked })} />
          支持语速 speed
        </label>
        <label className="tts-check">
          <input type="checkbox" checked={!!service.instructions} onChange={e => update({ instructions: e.target.checked })} />
          支持风格 instructions
        </label>
      </div> : <HttpFields service={service} change={update} maps={maps} setMaps={setMaps} />}
      {kind === 'http' && <label>敏感请求头名称
        <input type="text" placeholder="例如 X-API-Key" value={service.secretHeader ?? ''}
          onChange={e => update({ secretHeader: e.target.value || undefined })} />
      </label>}
      <label>{kind === 'http' ? '敏感请求头的值' : 'API Key'}
        <input type="password" autoComplete="new-password" spellCheck={false} value={secret} disabled={clear}
          placeholder={old?.credential ? '原凭据不回显，填写可替换' : '可选，免密服务留空'}
          onChange={e => setSecret(e.target.value)} />
      </label>
      <p>凭据与对话账号分开，默认存入系统凭据库。存储不可用时可选仅本次使用，退出后需重新填写。</p>
      <div className="tts-row">
        {old?.credential && <label className="tts-check">
          <input type="checkbox" checked={clear} onChange={e => { setClear(e.target.checked); setSecret('') }} />
          清除旧凭据，改为免密
        </label>}
        <label className="tts-check">
          <input type="checkbox" disabled={clear} checked={sessionOnly}
            onChange={e => setSessionOnly(e.target.checked)} />新密钥仅本次使用
        </label>
      </div>
      {old?.credential && credentialReady === false && !clear && !secret &&
        <p className="tts-warning">旧凭据不可用，请重新填写或清除。</p>}
    </>}
    <strong className="tts-section">服务默认参数</strong>
    <Parameters resolved={resolved} level="default" value={service.defaults}
      change={defaults => update({ defaults })} />
    {old && <p>使用范围 · {impact || '暂无精灵使用'}</p>}
    {kind !== 'system' && !issue && <Destination service={service} />}
    {consent && !issue && <label className="tts-check">
      <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      确认此目标。手动朗读时发送所选回复和合成参数，可能产生费用。
      {disable && '同时停用该服务并停止相关朗读，保留现有引用。'}
    </label>}
    {disable && !consent && <label className="tts-check">
      <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      确认停用并停止使用该服务的朗读，保留现有引用。
    </label>}
    <Audition visible={visible} config={preview} speech={speech} change={change} network blocked={issue} />
    <div className="tts-row">
      <button type="button" className="tts-primary" disabled={!allowed}
        onClick={() => save(next, change)}>保存服务</button>
      <button type="button" onClick={cancel}>取消</button>
    </div>
  </>
}
