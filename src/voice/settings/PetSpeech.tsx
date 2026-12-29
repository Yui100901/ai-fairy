import { useState } from 'react'
import type { Profile } from '../../profiles/model'
import type { Speech } from '../speech'
import { resolveSpeech, type Preferences, type TtsConfig } from '../tts'
import { Parameters, serviceLabel } from './Parameters'
import { Audition } from './Audition'
import './settings.css'

export function ServiceChoice({ services, value, change, label }: {
  services: TtsConfig['services']
  value: string
  change: (id: string) => void
  label: string
}) {
  return <label>{label}
    <select value={value} onChange={event => change(event.target.value)}>
      {!services.some(s => s.serviceId === value) && <option value={value} disabled>
        {value ? '原服务不可用，请重新选择' : '请选择服务'}
      </option>}
      {services.map(service => <option key={service.serviceId} value={service.serviceId} disabled={!service.enabled}>
        {serviceLabel(service)}{!service.enabled && '（已停用）'}
      </option>)}
    </select>
  </label>
}

export function PetSpeech({ config, pet, speech, grouped, network, change }: {
  config: TtsConfig
  pet: Profile
  speech?: Speech
  grouped?: boolean
  network: boolean
  change: (next: Preferences) => void
}) {
  const [open, setOpen] = useState(false)
  const prefs = pet.tts ?? {}
  const resolved = resolveSpeech(config, pet)
  const mode = prefs.disabled ? 'off' : prefs.serviceId ? 'assigned' : 'follow'
  function select(mode: string) {
    const next = { ...prefs }
    if (mode === 'off') next.disabled = true
    else {
      delete next.disabled
      if (mode === 'assigned') next.serviceId = prefs.serviceId ?? config.global.serviceId
      else delete next.serviceId
    }
    change(next)
  }

  return <details className="tts tts-pet" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>朗读设置 · {mode === 'off' ? '已关闭' : resolved.service?.name ?? '服务不可用'}</summary>
    {open && <>
      {grouped && <p>临时副本共用原件语音，每条回复只朗读一次。</p>}
      <label>朗读服务
        <select value={mode} onChange={event => select(event.target.value)}>
          <option value="follow">跟随全局服务</option>
          <option value="assigned">指定服务</option>
          <option value="off">关闭本只朗读</option>
        </select>
      </label>
      {mode === 'assigned' && <ServiceChoice services={config.services} label="指定语音服务"
        value={prefs.serviceId!} change={serviceId => change({ ...prefs, serviceId })} />}
      <div className="tts-row">
        <button type="button" onClick={() => change({})}>恢复全部继承</button>
      </div>
      {mode === 'off' ? <p>这只精灵将停止朗读，文字聊天不受影响。</p> : <>
        <p>保存后下次朗读生效。未自定义的项目跟随全局或服务默认值。</p>
        {resolved.service?.kind !== 'system' && resolved.service &&
          <p>手动朗读会把所选回复和合成参数发送至该服务，可能产生费用。</p>}
        <Parameters level="pet" resolved={resolved} value={prefs} change={change} />
        {speech && <Audition config={config} pet={pet} speech={speech} network={network} />}
      </>}
    </>}
  </details>
}
