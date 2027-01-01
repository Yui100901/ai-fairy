import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEnvironment } from '../../runtime/environment'
import type { Profile } from '../../profiles/model'
import { useLocalVoices, voiceProblem, type Speech } from '../speech'
import { endpoint, previewBody, resolveSpeech, validateService,
  type Change, type Service, type TtsConfig } from '../tts'
import { serviceLabel, voiceLabel } from './Parameters'

const phases = { idle: '', queued: '排队中…', synthesizing: '合成中…', playing: '播放中…' }

export function Destination({ service }: { service: Service }) {
  const url = endpoint(service)
  let insecure = false
  try {
    const target = new URL(url)
    insecure = target.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  } catch { return null }
  return <>
    <p className="tts-target">发送至 <bdi>{url}</bdi></p>
    {insecure && <p className="tts-warning">该远程服务使用明文 HTTP，文字和认证信息可能被他人读取。请优先使用 HTTPS。</p>}
  </>
}

export function Audition({ config, speech, pet, change, network, blocked, visible = true }: {
  config: TtsConfig
  speech: Speech
  pet?: Profile
  change?: Change
  network: boolean
  blocked?: string
  visible?: boolean
}) {
  const [text, setText] = useState('你好，今天过得怎么样？')
  const [confirm, setConfirm] = useState(false)
  const [started, setStarted] = useState(false)
  const [failure, setFailure] = useState('')
  const pending = useRef(false)
  const env = useEnvironment()
  const { service, params, error } = resolveSpeech(config, pet)
  const local = service?.kind === 'system'
  const voices = useLocalVoices(local)
  const active = speech.previewing && started
  const { stopPreview } = speech
  // Keep the sample text, but never carry consent or queued audio to an
  // edited destination, model or voice. An audition belongs to one draft.
  const target = JSON.stringify([service, params])
  useLayoutEffect(() => {
    setConfirm(false)
    setFailure('')
    return () => {
      if (pending.current) {
        pending.current = false
        stopPreview()
      }
    }
  }, [target, change?.secret, change?.clear, stopPreview, visible])
  useLayoutEffect(() => {
    if (!confirm) return
    // Unsent confirmations have no queue entry for useSpeech to cancel.
    return env.watch(() => { if (!env.visible()) setConfirm(false) })
  }, [confirm, env])
  useEffect(() => {
    if (started && !active) {
      pending.current = false
      setFailure(speech.previewError)
      setStarted(false)
    }
  }, [active, started, speech.previewError])

  if (!service) return <p className="tts-warning">{error ?? '请重新选择可用的语音服务。'}</p>
  const invalidService = blocked || validateService(service)
  const issue = invalidService || error ||
    (local ? voiceProblem(voices, params.voice, params.language) : !network ? '网络试听需要桌面版。' : '')
  const invalidText = !text.trim() || text.length > 400 || [...text].length > 200
  const disabled = !visible || !!issue || invalidText || speech.previewing
  function play() {
    if (disabled || !service || !env.visible()) return
    if (!local && !confirm) { setConfirm(true); return }
    setConfirm(false)
    setFailure('')
    pending.current = true
    setStarted(true)
    speech.preview({
      config, pet, text,
      change: local ? undefined : { ...change, serviceId: service.serviceId, confirmed: true },
    })
  }

  return <div className="tts-audition" role="group" aria-label="语音试听">
    <strong>试听 · {serviceLabel(service, config.services)}</strong>
    <p>音色 · {voiceLabel(service, params, voices)}</p>
    <label>试听短句
      <textarea rows={2} value={text} disabled={active} aria-invalid={invalidText}
        onChange={event => { setText(event.target.value); setConfirm(false) }} />
    </label>
    {invalidText && <p className="tts-warning">请输入 1–200 个字符的示例句。</p>}
    {service.kind === 'http' && !invalidService && !invalidText && <details>
      <summary>请求预览</summary>
      <p>仅展示示例句和 JSON 参数，不显示认证信息或请求头。</p>
      <pre>{JSON.stringify(previewBody(service, params, text), null, 2)}</pre>
    </details>}
    {issue && <p className="tts-warning">{issue}</p>}
    {confirm && !local && !issue && <>
      <Destination service={service} />
      <p>仅发送上面的试听短句和合成参数，服务可能收费。试听不会保存草稿。</p>
    </>}
    <div className="tts-row">
      {active ? <>
        <span role="status">{phases[speech.previewPhase]}</span>
        <button type="button" onClick={stopPreview}>停止试听</button>
      </> : <>
        <button type="button" disabled={disabled} onClick={play}>{confirm && !local ? '确认发送试听' : '试听'}</button>
        {confirm && !local && <button type="button" onClick={() => setConfirm(false)}>取消试听</button>}
      </>}
    </div>
    {failure && <p role="alert">{failure}</p>}
  </div>
}
