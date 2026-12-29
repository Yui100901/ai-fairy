import { useLayoutEffect, useRef, useState } from 'react'
import type { Profile } from '../profiles/model'
import { Destination } from '../voice/settings/Audition'
import { serviceLabel, voiceLabel } from '../voice/settings/Parameters'
import { useLocalVoices, type Speech } from '../voice/speech'
import { ttsFailure } from '../voice/speechPlayer'
import { resolveSpeech, type TtsApi, type TtsConfig } from '../voice/tts'
import { newId, type Line, type StudioApi } from './model'

export type Run = (request: () => Promise<string | void>) => void

export interface AudioProps {
  api?: StudioApi
  pet?: Profile
  tts: TtsConfig
  ttsApi?: TtsApi
  speech: Speech
  run: Run
  generating: (active: boolean) => void
}

type Props = AudioProps & {
  line: Line
  bind: (audio?: string) => void
}

// One confirmation and at most one in-flight request per destination and sentence.
export function LineAudio(props: Props) {
  const { pet, tts, line } = props
  const key = JSON.stringify([pet?.id, pet?.generation, pet?.revision, tts.revision, line])
  return <Sample key={key} {...props} />
}

function Sample({ api, ttsApi, tts, pet, line, bind, speech, run, generating }: Props) {
  const { service, params, error } = resolveSpeech(tts, pet)
  const local = service?.kind === 'system'
  const voices = useLocalVoices(!!pet && local)
  const [confirm, setConfirm] = useState<'preview' | 'generate'>()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const request = useRef<string | undefined>(undefined)
  const listening = useRef(false)
  const { stopPreview } = speech
  const text = line.text.trim()
  const audio = line.audio
  const valid = text && [...text].length <= 200
  const blocked = !valid || !!error || !service || !pet || (!local && (!ttsApi || !api))

  useLayoutEffect(() => {
    const cancel = () => {
      if (request.current) {
        void ttsApi?.cancel(request.current).catch(() => {})
        request.current = undefined
        generating(false)
      }
      if (listening.current) stopPreview()
    }
    const hide = () => {
      if (!document.hidden) return
      cancel()
      setPending(false)
      setConfirm(undefined)
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      cancel()
    }
  }, [ttsApi, stopPreview, generating])

  function audition() {
    if (blocked || !service || !pet || speech.previewing) return
    setConfirm(undefined)
    setFailure('')
    listening.current = true
    speech.preview({ config: tts, pet, text,
      change: local ? undefined : { serviceId: service.serviceId, confirmed: true } })
  }

  async function generate() {
    if (blocked || !service || !pet || !api || local || request.current || confirm !== 'generate') return
    const requestId = newId()
    request.current = requestId
    setConfirm(undefined)
    setFailure('')
    generating(true)
    setPending(true)
    try {
      const result = await api.generate({
        requestId, text, params, serviceId: service.serviceId, revision: service.revision,
        petId: pet.id, generation: pet.generation,
      })
      if (request.current !== requestId) {
        void api.discardAudio(result).catch(() => {})
        return
      }
      bind(result)
    } catch (reason) {
      if (request.current === requestId) setFailure(ttsFailure(reason))
    } finally {
      if (request.current === requestId) {
        request.current = undefined
        generating(false)
        setPending(false)
      }
    }
  }

  return <div className="fs-audio">
    <div className="fs-row">
      <strong>{audio ? '已绑定原音' : '尚无原音'}</strong>
      {api && <button disabled={pending || speech.previewing} onClick={() => run(async () => {
        const picked = await api.pickAudio()
        if (picked) bind(picked)
      })}>{audio ? '更换文件' : '选择 WAV / MP3'}</button>}
      {api && audio && <>
        <button disabled={pending || speech.previewing} onClick={() => {
          listening.current = true
          setConfirm(undefined)
          setFailure('')
          speech.sample(() => api.readAudio(audio), '台词原音')
        }}>试听原音</button>
        <button disabled={pending} onClick={() => run(async () => {
          if (await api.exportAudio(audio)) return '已另存语音文件。'
        })}>另存音频</button>
        <button disabled={pending} onClick={() => bind()}>清除原音</button>
      </>}
    </div>
    <p>每份音频最多 8 MiB。绑定后此句设为仅原音，保存台词库即可复用。</p>
    {!pet ? <p>选择运行位置后，可用该位置的声音试听或生成音频。</p> : <>
      {service && <p><strong>{serviceLabel(service)}</strong> · {voiceLabel(service, params, voices)} · {params.speed}×</p>}
      {error && <p className="fs-warning">{error}</p>}
      {local && <p>系统语音仅可直接朗读。生成文件请在语音服务中配置返回 WAV / MP3 的服务。</p>}
      {confirm && service && !local && <div className="fs-confirm">
        <Destination service={service} />
        <p>仅发送这句台词和合成参数，服务可能收费。{confirm === 'generate'
          ? '生成后会绑定到当前台词，并替换原音。' : '试听不会保存文件。'}</p>
        <q>{text}</q>
      </div>}
      <div className="fs-row">
        {pending ? <button onClick={() => {
          if (request.current) void ttsApi?.cancel(request.current).catch(() => {})
          request.current = undefined
          generating(false)
          setPending(false)
        }}>停止生成</button> : confirm ? <>
          <button className="fs-primary" disabled={!!blocked || speech.previewing}
            onClick={() => confirm === 'generate' ? void generate() : audition()}>
            {confirm === 'generate' ? '确认生成并绑定' : '确认发送试听'}
          </button>
          <button onClick={() => setConfirm(undefined)}>取消</button>
        </> : <>
          <button disabled={!!blocked || speech.previewing}
            onClick={() => local ? audition() : setConfirm('preview')}>试听 TTS</button>
          {!local && <button disabled={!!blocked || speech.previewing}
            onClick={() => setConfirm('generate')}>生成语音文件</button>}
        </>}
      </div>
    </>}
    {speech.previewing && <button onClick={stopPreview}>停止试听</button>}
    {failure && <p role="alert">{failure}</p>}
    {speech.previewError && <p role="alert">{speech.previewError}</p>}
  </div>
}
