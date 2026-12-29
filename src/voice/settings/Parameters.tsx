import { useLocalVoices, selectVoice } from '../speech'
import { setParam, type Field, type Params, type Preferences, type Resolved, type Service } from '../tts'
import { localChoices, VoicePicker, type Choice } from './VoicePicker'

const labels = { voice: '音色', language: '语言', speed: '语速', pitch: '音调', volume: '音量',
  emotion: '情感', instructions: '风格说明' }
const source = { default: '服务默认', global: '全局', pet: '本只精灵' }
const keys = Object.keys(labels) as Field[]

function choices(options?: Record<string, string>): Choice[] {
  return Object.entries(options ?? {}).map(([name, id]) => ({ label: name + ' · ' + id, id }))
}

export function serviceLabel(service: Service, services: Service[] = []) {
  if (service.kind === 'system') return service.name + ' · 本机'
  const suffix = service.serviceId.slice(-6)
  const ambiguous = services.some(s => s.serviceId !== service.serviceId && s.name === service.name &&
    s.serviceId.slice(-6) === suffix)
  return service.name + ' · ' + (ambiguous ? service.serviceId : suffix)
}

export function voiceLabel(service: Service, params: Required<Params>, voices: SpeechSynthesisVoice[]) {
  if (service.kind === 'system') {
    const current = selectVoice(voices, params.voice, params.language)
    return current ? current.name + ' · ' + current.lang : params.voice || '自动音色'
  }
  return choices(service.voices).find(v => v.id === params.voice)?.label ?? (params.voice || '自动音色')
}

export function Parameters({ resolved, value, level, change }: {
  resolved: Resolved
  value: Preferences
  level: keyof typeof source
  change: (next: Preferences) => void
}) {
  const { service, params, capabilities: caps, sources, warnings } = resolved
  const local = service?.kind === 'system'
  const voices = useLocalVoices(local)
  if (!service) return null
  const voice = sources.voice === level ? value.voice ?? params.voice : params.voice
  const options = local ? localChoices(voices, voice) : choices(service.voices)
  const emotions = service.emotions ?? { 活泼: 'happy', 温柔: 'gentle', 平静: 'calm' }

  const display = {
    voice: (voice ? '' : '自动 · ') + voiceLabel(service, params, voices),
    language: params.language || '自动识别',
    speed: params.speed + '×', pitch: params.pitch + '×', volume: params.volume + '%',
    emotion: Object.entries(emotions).find(([, id]) => id === params.emotion)?.[0] ?? (params.emotion || '中性'),
    instructions: params.instructions || '无',
  }

  function update(field: Field, next?: string | number) {
    if (level === 'default') {
      const draft = { ...value, [field]: next }
      if (next === undefined) delete draft[field]
      change(draft)
    } else {
      change(setParam(value, service!, field, next))
    }
  }

  function input(field: Field) {
    switch (field) {
      case 'voice': return <VoicePicker choices={options} value={voice} local={local}
        required={level === 'default' && service?.kind === 'openai'} change={id => update(field, id)} />
      case 'language': return <input type="text" aria-label="语言" value={params.language}
        placeholder="自动，如 zh-CN" maxLength={48} onChange={e => update(field, e.target.value)} />
      case 'instructions': return <input type="text" aria-label="风格说明" value={params.instructions}
        placeholder="例如，轻快自然，句尾稍作停顿" maxLength={500} onChange={e => update(field, e.target.value)} />
      case 'emotion': return <select aria-label="情感" value={params.emotion} onChange={e => update(field, e.target.value)}>
        <option value="">中性</option>
        {Object.entries(emotions).map(([name, id]) => <option key={name} value={id}>{name}</option>)}
        {params.emotion && !Object.values(emotions).includes(params.emotion) &&
          <option value={params.emotion}>原有偏好 · {params.emotion}</option>}
      </select>
      default: {
        const volume = field === 'volume'
        const min = field === 'speed' ? caps.minSpeed : 0
        const max = field === 'speed' ? caps.maxSpeed : volume ? 100 : 2
        return <input type="range" aria-label={labels[field]} aria-valuetext={display[field]}
          value={params[field]} min={min} max={max} step={volume ? 1 : 0.05}
          onChange={e => update(field, Number(e.target.value))} />
      }
    }
  }

  return <>
    <div className="tts-params">
      {keys.map(field => {
        const supported = caps[field]
        const custom = value[field] !== undefined
        const active = custom && sources[field] === level
        const editable = supported && (level === 'default' || active)
        const reset = level === 'default' ? '重置' : '恢复继承'
        return <div key={field} className="tts-param" role="group" aria-label={labels[field] + '设置'}>
          <div className="tts-row">
            <strong>{labels[field]}</strong>
            {supported && <span>{display[field]}</span>}
          </div>
          {supported ? <small>{level !== 'default' && (active ? '自定义 · ' : '继承 · ')}{source[sources[field]]}</small>
            : <small>{local ? '系统朗读不支持' : '当前服务未启用此参数'}</small>}
          {editable && input(field)}
          <div className="tts-row">
            {supported && level !== 'default' && !active &&
              <button type="button" aria-label={'自定义' + labels[field]}
                onClick={() => update(field, params[field])}>自定义</button>}
            {custom && <button type="button" aria-label={reset + labels[field]}
              onClick={() => update(field)}>{reset}</button>}
          </div>
        </div>
      })}
    </div>
    {warnings.map((warning, index) => <p className="tts-warning" key={index}>{warning}</p>)}
    {!local && <p>{caps.serverVolume ? '服务端应用音量，播放器不再调节。' : '音量由本机播放器调节。'}</p>}
  </>
}
